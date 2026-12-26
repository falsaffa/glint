package dashboards

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/encoding/protojson"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/charts"
	"github.com/falsaffa/glint/backend/internal/connections"
	"github.com/falsaffa/glint/backend/internal/filters"
)

// MaxFilters is the most filters a dashboard can have.
const MaxFilters = 20

// Filter is a dashboard filter: one value for some of its charts' filters.
type Filter struct {
	ID    string       `json:"id"`
	Name  string       `json:"name"`
	Kind  filters.Kind `json:"kind"`
	Links []Link       `json:"links"`
	// StartsAs is the value the dashboard opens with, as the API's
	// FilterValue in JSON, or empty for each chart's own. It's a value
	// someone chose, never data from a customer's database.
	StartsAs json.RawMessage `json:"starts_as,omitempty"`
}

// Link names one of a dashboard chart's filters.
type Link struct {
	ChartID  string `json:"chart_id"`
	FilterID string `json:"filter_id"`
}

// readFilters tidies and checks a dashboard's filters against its charts:
// each link must name a chart and one of its filters, of the filter's kind,
// and no chart filter can be linked twice.
func readFilters(in []*glintv1.DashboardFilter, list []Chart) ([]Filter, error) {
	if len(in) > MaxFilters {
		return nil, invalid(fmt.Sprintf("A dashboard can have at most %d filters.", MaxFilters))
	}
	chartFilters := map[Link]charts.Filter{}
	titles := map[string]string{}
	for _, c := range list {
		titles[c.ID] = c.Title
		for _, f := range c.Filters {
			chartFilters[Link{ChartID: c.ID, FilterID: f.ID}] = f
		}
	}
	var (
		out    []Filter
		ids    = map[string]bool{}
		linked = map[Link]string{}
	)
	for _, f := range in {
		name := strings.TrimSpace(f.Name)
		kind, knownKind := connections.KindFromProto(f.Kind)
		switch {
		case !validID(f.Id) || ids[f.Id]:
			return nil, invalid("Each dashboard filter needs its own id.")
		case name == "":
			return nil, invalid("Name each dashboard filter.")
		case utf8.RuneCountInString(name) > 100:
			return nil, invalid("Use dashboard filter names of at most 100 characters.")
		case strings.ContainsFunc(name, unicode.IsControl):
			return nil, invalid("Use dashboard filter names without control characters.")
		case !knownKind:
			return nil, invalid("Glint doesn't know one of the dashboard filters' kinds.")
		}
		ids[f.Id] = true
		filter := Filter{ID: f.Id, Name: name, Kind: kind, Links: []Link{}}
		for _, l := range f.Links {
			link := Link{ChartID: l.ChartId, FilterID: l.FilterId}
			target, ok := chartFilters[link]
			switch {
			case l.ChartId == "" || !ok:
				return nil, tell(connect.CodeFailedPrecondition, fmt.Sprintf("The dashboard filter “%s” is linked to a chart filter that isn't on the dashboard any more. Open the dashboard again.", name))
			case target.KindOrDate() != kind:
				return nil, invalid(fmt.Sprintf("The dashboard filter “%s” can't change “%s” on “%s”, which is another kind of filter.", name, target.Name, titles[l.ChartId]))
			case linked[link] != "":
				return nil, invalid(fmt.Sprintf("“%s” on “%s” is linked to two dashboard filters, “%s” and “%s”. Link it to one.", target.Name, titles[l.ChartId], linked[link], name))
			}
			linked[link] = name
			filter.Links = append(filter.Links, link)
		}
		if f.StartsAs != nil {
			startsAs, err := readStartsAs(f.StartsAs, name, kind)
			if err != nil {
				return nil, err
			}
			filter.StartsAs = startsAs
		}
		out = append(out, filter)
	}
	return out, nil
}

// readStartsAs checks a starting value, and keeps only the value itself.
func readStartsAs(v *glintv1.FilterValue, name string, kind filters.Kind) (json.RawMessage, error) {
	value, err := connections.ValueFromProto(v)
	if err == nil {
		value.Name = name
		err = value.Check()
	}
	var e *filters.Error
	if errors.As(err, &e) {
		return nil, invalid(fmt.Sprintf("The dashboard filter “%s” starts as a value Glint can't use. %s", name, e.Message))
	}
	if err != nil {
		return nil, err
	}
	if k, has := value.KindOf(); (has && k != kind) || (!has && kind == filters.Grain) {
		return nil, invalid(fmt.Sprintf("The dashboard filter “%s” starts as another kind of value.", name))
	}
	only := &glintv1.FilterValue{Value: v.Value}
	data, err := protojson.Marshal(only)
	return data, err
}

// FiltersToProto writes a dashboard's filters for the API.
func FiltersToProto(list []Filter) []*glintv1.DashboardFilter {
	var out []*glintv1.DashboardFilter
	for _, f := range list {
		p := &glintv1.DashboardFilter{Id: f.ID, Name: f.Name, Kind: connections.KindToProto[f.Kind]}
		for _, l := range f.Links {
			p.Links = append(p.Links, &glintv1.FilterLink{ChartId: l.ChartID, FilterId: l.FilterID})
		}
		if len(f.StartsAs) > 0 {
			startsAs := &glintv1.FilterValue{}
			if err := protojson.Unmarshal(f.StartsAs, startsAs); err == nil {
				p.StartsAs = startsAs
			}
		}
		out = append(out, p)
	}
	return out
}

// chartValues gives a chart's filters the values chosen for the dashboard
// filters linked to them. message says why the values can't be used, if
// they can't.
// ownValues turns values for a chart's own filters, by their ids, into values
// for its run.
func ownValues(c Chart, in []*glintv1.DashboardFilterValue) (values []*glintv1.FilterValue, message string) {
	own := map[string]charts.Filter{}
	for _, f := range c.Filters {
		own[f.ID] = f
	}
	for _, v := range in {
		f, ok := own[v.FilterId]
		switch {
		case !ok:
			return nil, "This chart doesn't have one of the filters any more. Open the dashboard again to see its filters."
		case v.Value == nil || v.Value.Value == nil:
			return nil, fmt.Sprintf("Choose a value for the filter “%s”.", f.Name)
		}
		delete(own, v.FilterId)
		values = append(values, &glintv1.FilterValue{Targets: f.Targets, Name: f.Name, Value: v.Value.Value})
	}
	return values, ""
}

func chartValues(c Chart, dashboard []Filter, in []*glintv1.DashboardFilterValue) (values []*glintv1.FilterValue, message string) {
	byID := map[string]Filter{}
	for _, f := range dashboard {
		byID[f.ID] = f
	}
	own := map[string]charts.Filter{}
	for _, f := range c.Filters {
		own[f.ID] = f
	}
	seen := map[string]bool{}
	for _, v := range in {
		f, ok := byID[v.FilterId]
		switch {
		case !ok:
			return nil, "This dashboard doesn't have one of the filters any more. Open the dashboard again to see its filters."
		case seen[v.FilterId]:
			return nil, fmt.Sprintf("The dashboard filter “%s” was given two values.", f.Name)
		case v.Value == nil || v.Value.Value == nil:
			return nil, fmt.Sprintf("Choose a value for the dashboard filter “%s”.", f.Name)
		}
		seen[v.FilterId] = true
		for _, l := range f.Links {
			target, ok := own[l.FilterID]
			if l.ChartID != c.ID || !ok {
				continue
			}
			values = append(values, &glintv1.FilterValue{Targets: target.Targets, Name: f.Name, Value: v.Value.Value})
		}
	}
	return values, ""
}
