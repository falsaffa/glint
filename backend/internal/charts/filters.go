package charts

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/filters"
)

const (
	// MaxFilters is the most filters a chart can have.
	MaxFilters = 20
	// maxTargets is the most conditions one filter can change.
	maxTargets = 20
)

// Runner reads and runs SQL on a chart's database. connections.Service is one.
type Runner interface {
	FindTargets(ctx context.Context, connectionID, sql string) (filters.Result, error)
	Run(ctx context.Context, connectionID, sql string, values []*glintv1.FilterValue) (*glintv1.QueryResult, *glintv1.QueryError, error)
	ValueLister
}

// ValueLister reads the values a text target's column holds, for a filter's picker.
type ValueLister interface {
	ListValues(ctx context.Context, connectionID, sql, target string) (*glintv1.ListFilterValuesResponse, error)
}

// HasTarget says whether one of the filters names a target. Saved content
// lists values only for its own filters, so a Viewer reads no other column.
func HasTarget(list []Filter, target string) bool {
	return slices.ContainsFunc(list, func(f Filter) bool { return slices.Contains(f.Targets, target) })
}

// readFilters tidies and checks the filters a user wants to save, apart from
// whether they're in the SQL.
func ReadFilters(in []*glintv1.ChartFilter) ([]Filter, error) {
	if len(in) > MaxFilters {
		return nil, invalid(fmt.Sprintf("A chart can have at most %d filters.", MaxFilters))
	}
	var (
		out     []Filter
		ids     = map[string]bool{}
		targets = map[string]bool{}
	)
	for _, f := range in {
		name := strings.TrimSpace(f.Name)
		kind, knownKind := connections.KindFromProto(f.Kind)
		switch {
		case !knownKind:
			return nil, invalid("Glint doesn't know one of the filters' kinds.")
		case !validID(f.Id) || ids[f.Id]:
			return nil, invalid("Each filter needs its own id.")
		case name == "":
			return nil, invalid("Name each filter.")
		case utf8.RuneCountInString(name) > 100:
			return nil, invalid("Use filter names of at most 100 characters.")
		case strings.ContainsFunc(name, unicode.IsControl):
			return nil, invalid("Use filter names without control characters.")
		case len(f.Targets) == 0:
			return nil, invalid(fmt.Sprintf("The filter “%s” needs a condition to change.", name))
		case len(f.Targets) > maxTargets:
			return nil, invalid(fmt.Sprintf("A filter can change at most %d conditions.", maxTargets))
		}
		ids[f.Id] = true
		for _, t := range f.Targets {
			if t == "" || len(t) > 1000 || targets[t] {
				return nil, invalid("Each condition can belong to only one filter.")
			}
			targets[t] = true
		}
		if kind == filters.Date {
			kind = ""
		}
		out = append(out, Filter{ID: f.Id, Name: name, Targets: f.Targets, Kind: kind})
	}
	return out, nil
}

// checkTargets refuses filters whose conditions aren't in the SQL, so that a
// saved filter never quietly changes nothing.
func (s *Service) checkTargets(ctx context.Context, in Input) error {
	return CheckTargets(ctx, s.Runner, in.ConnectionID, in.SQL, in.Filters)
}

// TargetFinder reads SQL for the conditions filters can change.
type TargetFinder interface {
	FindTargets(ctx context.Context, connectionID, sql string) (filters.Result, error)
}

// CheckTargets refuses filters whose conditions aren't in sql, or are of
// another kind. Its errors are ready to return from the API, apart from
// ErrNoConnection.
func CheckTargets(ctx context.Context, finder TargetFinder, connectionID, sql string, list []Filter) error {
	if len(list) == 0 {
		return nil
	}
	found, err := finder.FindTargets(ctx, connectionID, sql)
	if errors.Is(err, connections.ErrNotFound) {
		return ErrNoConnection
	}
	if err != nil {
		return err
	}
	if found.Unreadable != "" {
		return tell(connect.CodeFailedPrecondition, "Glint can't keep this chart's filters, because it can't read the SQL. "+found.Unreadable)
	}
	if f, ok := missing(list, found); ok {
		return tell(connect.CodeFailedPrecondition, fmt.Sprintf("The filter “%s” isn't in the SQL any more. Fix it in the Filters tab, or switch it off.", f.Name))
	}
	byKey := map[string]filters.Target{}
	for _, t := range found.Targets {
		byKey[t.Key] = t
	}
	for _, f := range list {
		for _, key := range f.Targets {
			if t := byKey[key]; t.Kind != f.KindOrDate() {
				return tell(connect.CodeFailedPrecondition, fmt.Sprintf("The filter “%s” is for %s, and the conditions on %s in the %s hold %s. A filter's conditions are all of one kind.", f.Name, kindWords[f.KindOrDate()], t.Column, t.Place, kindWords[t.Kind]))
			}
		}
	}
	return nil
}

// kindWords says what each kind of filter holds, in a message.
var kindWords = map[filters.Kind]string{filters.Date: "dates", filters.Text: "text", filters.Number: "numbers", filters.Boolean: "true or false", filters.Grain: "a time grain"}

// missing returns the first filter with a condition that isn't in found.
func missing(list []Filter, found filters.Result) (Filter, bool) {
	keys := map[string]bool{}
	for _, t := range found.Targets {
		keys[t.Key] = true
	}
	for _, f := range list {
		for _, t := range f.Targets {
			if !keys[t] {
				return f, true
			}
		}
	}
	return Filter{}, false
}

// FiltersToProto writes filters for the API.
func FiltersToProto(list []Filter) []*glintv1.ChartFilter {
	var out []*glintv1.ChartFilter
	for _, f := range list {
		out = append(out, &glintv1.ChartFilter{Id: f.ID, Name: f.Name, Targets: f.Targets, Kind: connections.KindToProto[f.KindOrDate()]})
	}
	return out
}

// RunChart runs a saved chart's own SQL, with periods for its filters. Callers
// send only the chart and the periods, never SQL.
func (s *Service) RunChart(ctx context.Context, req *connect.Request[glintv1.RunChartRequest]) (*connect.Response[glintv1.RunChartResponse], error) {
	_, result, queryErr, err := s.run(ctx, "run chart", req.Msg.ChartId, req.Msg.Filters)
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.RunChartResponse{Outcome: &glintv1.RunChartResponse_Error{Error: queryErr}}), nil
	}
	return connect.NewResponse(&glintv1.RunChartResponse{Outcome: &glintv1.RunChartResponse_Result{Result: result}}), nil
}

// run runs a saved chart that the caller can open. Its error is ready to return
// from the API.
func (s *Service) run(ctx context.Context, action, chartID string, in []*glintv1.ChartFilterValue) (Chart, *glintv1.QueryResult, *glintv1.QueryError, error) {
	if !validID(chartID) {
		return Chart{}, nil, nil, fail(action, ErrNotFound)
	}
	c, err := s.Store.Get(ctx, auth.CurrentUser(ctx).ID, chartID)
	if err != nil {
		return Chart{}, nil, nil, fail(action, err)
	}
	if c.ConnectionID == "" {
		return Chart{}, nil, nil, tell(connect.CodeFailedPrecondition, "This chart's database connection was deleted. Choose a database for it, and save it.")
	}
	values, refused, err := s.filterValues(ctx, c, in)
	if err != nil {
		return Chart{}, nil, nil, fail(action, err)
	}
	if refused != "" {
		return c, nil, &glintv1.QueryError{Message: refused}, nil
	}
	result, queryErr, err := s.Runner.Run(audit.ForContent(ctx, c.target(), ""), c.ConnectionID, c.SQL, values)
	if err != nil {
		return Chart{}, nil, nil, fail(action, err)
	}
	return c, result, queryErr, nil
}

// filterValues matches values with a chart's filters. If they don't fit, it
// says why.
func (s *Service) filterValues(ctx context.Context, c Chart, in []*glintv1.ChartFilterValue) (values []*glintv1.FilterValue, refused string, err error) {
	byID := map[string]Filter{}
	for _, f := range c.Filters {
		byID[f.ID] = f
	}
	var used []Filter
	for _, v := range in {
		f, ok := byID[v.FilterId]
		if !ok {
			return nil, "This chart doesn't have one of the filters any more. Open the chart again to see its filters.", nil
		}
		delete(byID, v.FilterId)
		used = append(used, f)
		value := &glintv1.FilterValue{Targets: f.Targets, Name: f.Name}
		switch x := v.Value.(type) {
		case *glintv1.ChartFilterValue_Time:
			value.Value = &glintv1.FilterValue_Time{Time: x.Time}
		case *glintv1.ChartFilterValue_Text:
			value.Value = &glintv1.FilterValue_Text{Text: x.Text}
		case *glintv1.ChartFilterValue_Number:
			value.Value = &glintv1.FilterValue_Number{Number: x.Number}
		case *glintv1.ChartFilterValue_Boolean:
			value.Value = &glintv1.FilterValue_Boolean{Boolean: x.Boolean}
		case *glintv1.ChartFilterValue_Grain:
			value.Value = &glintv1.FilterValue_Grain{Grain: x.Grain}
		case *glintv1.ChartFilterValue_Any:
			value.Value = &glintv1.FilterValue_Any{Any: x.Any}
		default:
			return nil, fmt.Sprintf("Choose a value for the filter “%s”.", f.Name), nil
		}
		values = append(values, value)
	}
	if len(values) > 0 {
		found, err := s.Runner.FindTargets(ctx, c.ConnectionID, c.SQL)
		if err != nil {
			return nil, "", err
		}
		// Unreadable SQL is explained when the values are applied.
		if f, ok := missing(used, found); ok && found.Unreadable == "" {
			return nil, fmt.Sprintf("The filter “%s” isn't in the chart's query any more, so the chart can't run with a period for it.", f.Name), nil
		}
	}
	return values, "", nil
}

// ListChartFilterValues lists the values a text filter on a saved chart can
// offer, from its saved SQL. Viewing the chart is enough: it reads only
// columns its filters name.
func (s *Service) ListChartFilterValues(ctx context.Context, req *connect.Request[glintv1.ListChartFilterValuesRequest]) (*connect.Response[glintv1.ListChartFilterValuesResponse], error) {
	if !validID(req.Msg.ChartId) {
		return nil, fail("list chart filter values", ErrNotFound)
	}
	c, err := s.Store.Get(ctx, auth.CurrentUser(ctx).ID, req.Msg.ChartId)
	if err != nil {
		return nil, fail("list chart filter values", err)
	}
	if c.ConnectionID == "" {
		return nil, tell(connect.CodeFailedPrecondition, "This chart's database connection was deleted. Choose a database for it, and save it.")
	}
	if !HasTarget(c.Filters, req.Msg.Target) {
		return nil, invalid("This chart doesn't have that filter any more. Open the chart again to see its filters.")
	}
	res, err := s.Runner.ListValues(audit.ForContent(ctx, c.target(), ""), c.ConnectionID, c.SQL, req.Msg.Target)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(&glintv1.ListChartFilterValuesResponse{Values: res.Values, More: res.More, FromColumn: res.FromColumn}), nil
}
