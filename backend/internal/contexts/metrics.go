package contexts

import (
	"context"
	"fmt"
	"net/url"
	"reflect"
	"slices"
	"strings"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/analysis"
	"github.com/falsaffa/glint/backend/internal/audit"
	"github.com/falsaffa/glint/backend/internal/auth"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/filters"
)

// maxCompared is the most numbers that RunMetric compares at once.
const maxCompared = 500

// ran is a metric's chart and what its query just returned. The rows are never
// kept.
type ran struct {
	Entry
	chart  Chart
	result *glintv1.QueryResult
	// failed is why there's no result, if the database refused.
	failed *glintv1.QueryError
	facts  *analysis.Facts
	// link opens the metric's page with the same period.
	link *url.URL
}

// ShowMetric runs a metric's chart, for an AI app to draw.
func (s *Service) ShowMetric(ctx context.Context, req *connect.Request[glintv1.ShowMetricRequest]) (*connect.Response[glintv1.ShowMetricResponse], error) {
	const action = "show metric"
	r, err := s.runMetric(ctx, req.Msg.Id, req.Msg.ConnectionId, req.Msg.Period, analysis.MetricRequest{})
	if err != nil {
		return nil, fail(action, err)
	}
	res := &glintv1.ShowMetricResponse{Metric: r.factsToProto()}
	if r.failed != nil {
		res.Outcome = &glintv1.ShowMetricResponse_Error{Error: r.failed}
		return connect.NewResponse(res), nil
	}
	colors, err := s.Store.Colors(ctx)
	if err != nil {
		return nil, fail(action, err)
	}
	shown, err := charts.Shown(ctx, r.Name, r.chart.Config, r.result, colors, r.link)
	if err != nil {
		return nil, fail(action, err)
	}
	res.Outcome = &glintv1.ShowMetricResponse_Chart{Chart: shown}
	return connect.NewResponse(res), nil
}

// RunMetric runs a metric's chart, and says how other numbers differ from it.
func (s *Service) RunMetric(ctx context.Context, req *connect.Request[glintv1.RunMetricRequest]) (*connect.Response[glintv1.RunMetricResponse], error) {
	if len(req.Msg.Compare) > maxCompared {
		return nil, invalid(fmt.Sprintf("Compare at most %d numbers at once.", maxCompared))
	}
	compare := analysis.MetricRequest{YourTotal: strings.TrimSpace(req.Msg.CompareTotal)}
	for _, one := range req.Msg.Compare {
		compare.Yours = append(compare.Yours, analysis.Yours{At: strings.TrimSpace(one.At), Value: strings.TrimSpace(one.Value)})
	}
	r, err := s.runMetric(ctx, req.Msg.Id, req.Msg.ConnectionId, req.Msg.Period, compare)
	if err != nil {
		return nil, fail("run metric", err)
	}
	res := &glintv1.RunMetricResponse{Metric: r.factsToProto()}
	if r.failed != nil {
		res.Outcome = &glintv1.RunMetricResponse_Error{Error: r.failed}
		return connect.NewResponse(res), nil
	}
	res.Outcome = &glintv1.RunMetricResponse_Result{Result: r.result}
	for _, c := range r.facts.Compared {
		res.Compared = append(res.Compared, comparedToProto(c))
	}
	if c := r.facts.ComparedTotal; c != nil {
		res.ComparedTotal = comparedToProto(*c)
	}
	if len(compare.Yours) > 0 || compare.YourTotal != "" {
		res.NotCompared = obstacles[r.facts.Obstacle]
	}
	return connect.NewResponse(res), nil
}

// obstacles say why numbers weren't compared. They match Obstacle in
// analysis/src/metric.rs.
var obstacles = map[string]string{
	"":          "",
	"chartType": "Only a bar or line chart can be compared by period. Compare with the rows yourself.",
	"series":    "The chart has several series, so Glint can't tell which to compare with. Compare with the rows yourself.",
	"dates":     "The chart isn't by date. Compare with the rows yourself.",
	"repeated":  "The chart has several rows for one date. Compare with the rows yourself.",
	"values":    "The chart's values can't be read as numbers. Compare with the rows yourself.",
	"yours":     "A number or date of yours can't be read. Write numbers with only digits, such as 1310200.50, and dates as 2026-03-01.",
	"noTotal":   "The metric's periods don't add up to a total, so there's none to compare with. Start from its SQL, and query the whole period at once.",
	"cutOff":    "The rows were cut off at Glint's limit, so there's no total. Choose a shorter period.",
}

// runMetric runs the chart a metric has for a connection. compare has the
// numbers to compare with it, if any.
func (s *Service) runMetric(ctx context.Context, id, connectionID string, period *glintv1.TimeRange, compare analysis.MetricRequest) (ran, error) {
	e, err := s.get(ctx, id)
	if err != nil {
		return ran{}, err
	}
	v, err := s.viewer(ctx)
	if err != nil {
		return ran{}, err
	}
	r := ran{Entry: e}
	if r.chart, err = v.chooseChart(e, connectionID); err != nil {
		return ran{}, err
	}
	r.link = s.BaseURL.JoinPath("context", e.ID)
	address := url.Values{"connection": {r.chart.ConnectionID}}

	var dates []charts.Filter
	for _, f := range r.chart.Filters {
		if f.KindOrDate() == filters.Date {
			dates = append(dates, f)
		}
	}
	var values []*glintv1.FilterValue
	if period != nil {
		if len(dates) != 1 {
			why := "has no date filter"
			if len(dates) > 1 {
				why = "has several date filters"
			}
			return ran{}, auth.Tell(connect.CodeFailedPrecondition, fmt.Sprintf(
				"The chart of “%s” %s, so it can't be asked for a period. Run it without one and use the rows you need, or start from its SQL and tell the user that you did.", e.Name, why))
		}
		if err := charts.CheckTargets(ctx, s.Connections, r.chart.ConnectionID, r.chart.SQL, dates); err != nil {
			return ran{}, err
		}
		values = []*glintv1.FilterValue{{Name: dates[0].Name, Targets: dates[0].Targets, Value: &glintv1.FilterValue_Time{Time: period}}}
		charts.AddToAddress(address, dates[0].ID, values[0])
	}
	r.link.RawQuery = address.Encode()
	if r.result, r.failed, err = s.Connections.Run(audit.ForContent(ctx, aboutEntry(e.ID, e.Name), ""), r.chart.ConnectionID, r.chart.SQL, values); err != nil || r.failed != nil {
		return r, err
	}
	if len(dates) == 1 {
		if compare.From, compare.To, err = s.edges(ctx, r.chart, dates[0], period); err != nil {
			return ran{}, err
		}
	}
	r.facts, err = s.facts(ctx, r.chart, r.result, compare)
	return r, err
}

// chooseChart finds a metric's chart for a connection, or its only one.
func (v viewer) chooseChart(e Entry, connectionID string) (Chart, error) {
	if e.Type != Metric {
		return Chart{}, invalid(fmt.Sprintf("“%s” isn't a metric, so it has no chart.", e.Name))
	}
	var (
		have  []Chart
		names []string
		some  bool
	)
	for _, c := range e.Charts {
		if c.ConnectionID == "" {
			continue
		}
		some = true
		if v.canQuery(c.ConnectionID) {
			have = append(have, c)
			names = append(names, fmt.Sprintf("%s (%s)", v.names[c.ConnectionID], c.ConnectionID))
		}
	}
	if connectionID != "" {
		if v.names[connectionID] == "" {
			return Chart{}, ErrNoConnection
		}
		if !v.canQuery(connectionID) {
			return Chart{}, errCantQuery
		}
		if i := slices.IndexFunc(have, func(c Chart) bool { return c.ConnectionID == connectionID }); i >= 0 {
			return have[i], nil
		}
		message := fmt.Sprintf("“%s” has no chart for %s. Its meaning still holds there: write SQL that fits it, and tell the user that no approved chart was used.", e.Name, v.names[connectionID])
		if len(names) > 0 {
			message += " It has a chart for " + strings.Join(names, ", ") + "."
		}
		return Chart{}, auth.Tell(connect.CodeFailedPrecondition, message)
	}
	switch {
	case len(have) == 1:
		return have[0], nil
	case len(have) > 1:
		return Chart{}, invalid(fmt.Sprintf("“%s” has a chart for each of these connections: %s. Say which with connection_id. If it isn't clear, ask the user.", e.Name, strings.Join(names, ", ")))
	case some:
		return Chart{}, errCantQuery
	}
	return Chart{}, auth.Tell(connect.CodeFailedPrecondition, fmt.Sprintf("The connection that “%s” had a chart for was deleted. An admin can choose another for it.", e.Name))
}

var errCantQuery = auth.Tell(connect.CodePermissionDenied, "You can't query this metric's database. Ask an admin for Can query on it.")

// edges are when the dates that a chart ran for start and end: those of period,
// or without one, those its SQL has. Both are empty if Glint can't tell.
func (s *Service) edges(ctx context.Context, chart Chart, f charts.Filter, period *glintv1.TimeRange) (from, to string, err error) {
	found, err := s.Connections.FindTargets(ctx, chart.ConnectionID, chart.SQL)
	if err != nil {
		return "", "", err
	}
	var targets []filters.Target
	for _, t := range found.Targets {
		if slices.Contains(f.Targets, t.Key) {
			targets = append(targets, t)
		}
	}
	if len(targets) == 0 {
		return "", "", nil
	}
	dates := targets[0].Written
	if period != nil {
		given, err := connections.TimeRangeFromProto(period)
		if err != nil {
			return "", "", err
		}
		dates = &given
	} else if slices.ContainsFunc(targets, func(t filters.Target) bool { return !reflect.DeepEqual(t.Written, dates) }) {
		return "", "", nil
	}
	if dates == nil {
		return "", "", nil
	}
	now, err := s.Connections.LocalNow(ctx, chart.ConnectionID)
	if err != nil {
		return "", "", err
	}
	reader, err := s.Connections.Reader(ctx, chart.ConnectionID)
	if err != nil {
		return "", "", err
	}
	return targets[0].Edges(*dates, reader.Tables, now, now.Location())
}

// facts works out what a chart's rows say. request has what isn't about the
// chart: the dates it ran for, and numbers to compare.
func (s *Service) facts(ctx context.Context, chart Chart, result *glintv1.QueryResult, request analysis.MetricRequest) (*analysis.Facts, error) {
	now, err := s.Connections.LocalNow(ctx, chart.ConnectionID)
	if err != nil {
		return nil, err
	}
	request.Request = charts.AnalysisRequest(chart.Config, result)
	request.AddsUp, request.Length, request.Now = chart.AddsUp, chart.Period, now.Format("2006-01-02T15:04")
	return analysis.Metric(ctx, request)
}

func (r ran) factsToProto() *glintv1.MetricFacts {
	out := &glintv1.MetricFacts{Meaning: r.Meaning, By: r.chart.Period, AddsUp: r.chart.AddsUp}
	if r.facts != nil {
		out.By, out.Total, out.PartlyCounted, out.Unfinished = r.facts.Length, r.facts.Total, r.facts.Cut, r.facts.Unfinished
	}
	return out
}

func comparedToProto(c analysis.Compared) *glintv1.ComparedNumber {
	return &glintv1.ComparedNumber{At: c.At, Metric: c.Metric, Yours: c.Yours, Difference: c.Difference, DifferencePercent: c.Percent}
}
