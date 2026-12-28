package charts_test

import (
	"encoding/json"
	"net/url"
	"os"
	"strings"
	"testing"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/analysis"
	"github.com/falsaffa/glint/backend/internal/chartcolors"
	"github.com/falsaffa/glint/backend/internal/charts"
)

const lineConfig = `{"version": 1, "type": "series", "x": {"column": "x"}, "series": [{"type": "line", "column": "y"}]}`

func newChart(connectionID string) *glintv1.ShowNewChartRequest {
	return &glintv1.ShowNewChartRequest{Name: "Revenue", ConnectionId: connectionID, Query: "SELECT x, y FROM t", Config: lineConfig}
}

func twoColumns() *glintv1.QueryResult {
	one := "1"
	return result([]analysis.Column{{Name: "x", Type: "int4"}, {Name: "y", Type: "int4"}}, [][]*string{{&one, &one}})
}

func TestShowingASavedChart(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	in := input("Revenue")
	in.ConnectionId = f.connection(t, "Shop")
	chart := f.create(t, ada, f.myFolder(t, ada), in)
	f.runner.result = twoColumns()

	res, err := f.ShowChart(ada, connect.NewRequest(&glintv1.ShowChartRequest{ChartId: chart.Id}))
	if err != nil {
		t.Fatal(err)
	}
	shown := res.Msg.GetChart()
	if shown.GetName() != "Revenue" || shown.Config != chart.Config || len(shown.Result.Rows) != 1 ||
		len(shown.Colors.Light.Palette) != 8 || shown.Analysis != "" || shown.Url != "https://glint.example/charts/"+chart.Id {
		t.Errorf("got %+v", shown)
	}

	f.runner.queryErr = &glintv1.QueryError{Message: "no such table"}
	res, err = f.ShowChart(ada, connect.NewRequest(&glintv1.ShowChartRequest{ChartId: chart.Id}))
	if err != nil || res.Msg.GetError().GetMessage() != "no such table" {
		t.Errorf("got %v, %v", res, err)
	}
	if _, err := f.ShowChart(f.signIn(t, "bob"), connect.NewRequest(&glintv1.ShowChartRequest{ChartId: chart.Id})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("someone else: %v", err)
	}
}

// The page that draws charts in AI apps can't run the analysis itself.
func TestAShownChartHasTheAnswerForItsLines(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	in := input("Daily sales")
	in.ConnectionId = f.connection(t, "Shop")
	in.Config = `{"version": 1, "type": "series", "x": {"column": "x"}, "series": [{"type": "line", "column": "y"}, {"type": "line", "column": "z"}], "analysis": {"series": 0, "show": ["average"], "leaveOutLast": true, "others": [{"series": 1, "percentiles": [50], "show": []}]}}`
	chart := f.create(t, ada, f.myFolder(t, ada), in)
	two, four, monday, tuesday := "2", "4", "2026-12-14", "2026-12-15"
	wednesday, nine := "2026-12-16", "9"
	f.runner.result = result([]analysis.Column{{Name: "x", Type: "date"}, {Name: "y", Type: "int4"}, {Name: "z", Type: "int4"}},
		[][]*string{{&monday, &two, &four}, {&tuesday, &four, &four}, {&wednesday, &nine, &nine}})

	res, err := f.ShowChart(ada, connect.NewRequest(&glintv1.ShowChartRequest{ChartId: chart.Id}))
	if err != nil {
		t.Fatal(err)
	}
	var answers []analysis.Analysis
	if err := json.Unmarshal([]byte(res.Msg.GetChart().GetAnalysis()), &answers); err != nil || len(answers) != 2 {
		t.Fatalf("got %q, %v", res.Msg.GetChart().GetAnalysis(), err)
	}
	// One for each series, in the config's order, and neither with the last value.
	if first := answers[0].Summary; first == nil || first.Average != 3 || len(first.Percentiles) != 0 {
		t.Errorf("the first series: got %+v", first)
	}
	if second := answers[1].Summary; second == nil || second.Average != 4 || len(second.Percentiles) != 1 || second.Percentiles[0].Value != 4 {
		t.Errorf("the second series: got %+v", second)
	}
}

func TestAShownChartHasAnAnswerForEachSeriesWithLines(t *testing.T) {
	one, two := "1", "2"
	rows := result([]analysis.Column{{Name: "x", Type: "int4"}, {Name: "y", Type: "int4"}}, [][]*string{{&one, &one}, {&two, &two}})
	for kept, want := range map[string]int{
		`{"series": 0, "percentiles": [25], "show": []}`:                                 1,
		`{"series": 0, "show": [], "others": [{"series": 1, "show": ["trend"]}]}`:        2,
		`{"series": 0, "show": []}`:                                                      0,
		`{"series": 0, "show": [], "others": [{"series": 1, "show": []}]}`:               0,
		`{"series": 7, "show": ["trend"], "others": [{"series": 1, "show": ["trend"]}]}`: 2,
	} {
		config := `{"version": 1, "type": "series", "x": {"column": "x"}, "series": [{"type": "line", "column": "y"}, {"type": "bar", "column": "y"}], "analysis": ` + kept + `}`
		shown, err := charts.Shown(t.Context(), "Sales", config, rows, chartcolors.Colors{}, &url.URL{})
		if err != nil {
			t.Fatal(err)
		}
		var answers []analysis.Analysis
		if shown.Analysis != "" {
			if err := json.Unmarshal([]byte(shown.Analysis), &answers); err != nil {
				t.Fatal(err)
			}
		}
		if len(answers) != want {
			t.Errorf("%s: got %d answers, want %d", kept, len(answers), want)
		}
	}
}

func TestShowingANewChartKeepsOnlyItsLink(t *testing.T) {
	f := newFixture(t)
	ada, bob := f.signIn(t, "ada"), f.signIn(t, "bob")
	shop := f.connection(t, "Shop")
	f.runner.result = twoColumns()

	show := func() string {
		t.Helper()
		res, err := f.ShowNewChart(ada, connect.NewRequest(newChart(shop)))
		if err != nil || res.Msg.GetChart() == nil {
			t.Fatalf("got %v, %v", res, err)
		}
		id, ok := strings.CutPrefix(res.Msg.GetChart().Url, "https://glint.example/shown/")
		if !ok {
			t.Fatalf("got link %q", res.Msg.GetChart().Url)
		}
		return id
	}
	id := show()
	// An app that shows the chart again, such as when a conversation is reopened, gets the same link.
	if again := show(); again != id {
		t.Errorf("shown again, it got another link")
	}

	open, err := f.GetShownChart(ada, connect.NewRequest(&glintv1.GetShownChartRequest{Id: id}))
	if err != nil {
		t.Fatal(err)
	}
	if c := open.Msg.Chart; c.Name != "Revenue" || c.ConnectionId != shop || c.Query != "SELECT x, y FROM t" || !json.Valid([]byte(c.Config)) {
		t.Errorf("got %+v", c)
	}
	if _, err := f.GetShownChart(bob, connect.NewRequest(&glintv1.GetShownChartRequest{Id: id})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("someone else opened it: %v", err)
	}

	// It has SQL, so it needs Can query for as long as it's there.
	if _, err := f.pool.Exec(t.Context(), `DELETE FROM connection_grants`); err != nil {
		t.Fatal(err)
	}
	// Ada is an Admin, who can query every database.
	if _, err := f.pool.Exec(t.Context(), `UPDATE shown_charts SET user_id = (SELECT id FROM users WHERE name = 'bob')`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.GetShownChart(bob, connect.NewRequest(&glintv1.GetShownChartRequest{Id: id})); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("without Can query: %v", err)
	}
	if _, err := f.ShowNewChart(bob, connect.NewRequest(newChart(shop))); connect.CodeOf(err) != connect.CodePermissionDenied {
		t.Errorf("without Can query, showing: %v", err)
	}
}

func TestLinksToShownChartsEnd(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	f.runner.result = twoColumns()
	res, err := f.ShowNewChart(ada, connect.NewRequest(newChart(shop)))
	if err != nil {
		t.Fatal(err)
	}
	id := strings.TrimPrefix(res.Msg.GetChart().Url, "https://glint.example/shown/")
	if _, err := f.pool.Exec(t.Context(), `UPDATE shown_charts SET created_at = now() - interval '31 days'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.GetShownChart(ada, connect.NewRequest(&glintv1.GetShownChartRequest{Id: id})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("after 31 days: %v", err)
	}
	// The next chart shown clears it away.
	other := newChart(shop)
	other.Name = "Orders"
	if _, err := f.ShowNewChart(ada, connect.NewRequest(other)); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM shown_charts`).Scan(&left); err != nil || left != 1 {
		t.Errorf("%d are left, %v", left, err)
	}
}

func TestANewChartIsCheckedBeforeItsKept(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	shop := f.connection(t, "Shop")
	f.runner.result = twoColumns()
	tests := map[string]struct {
		change  func(*glintv1.ShowNewChartRequest)
		problem string
	}{
		"a column that isn't there": {func(r *glintv1.ShowNewChartRequest) { r.Config = strings.Replace(lineConfig, `"y"`, `"total"`, 1) }, `names a column "total", which the query doesn't return. It returns "x", "y".`},
		"a column in a table": {func(r *glintv1.ShowNewChartRequest) {
			r.Config = `{"version": 1, "type": "table", "columns": [{"column": "x"}, {"column": "z"}]}`
		}, `"z"`},
		"no name":     {func(r *glintv1.ShowNewChartRequest) { r.Name = " " }, "name"},
		"no query":    {func(r *glintv1.ShowNewChartRequest) { r.Query = "" }, "query"},
		"no config":   {func(r *glintv1.ShowNewChartRequest) { r.Config = "" }, "config"},
		"no database": {func(r *glintv1.ShowNewChartRequest) { r.ConnectionId = "" }, "doesn't exist"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			in := newChart(shop)
			tt.change(in)
			if _, err := f.ShowNewChart(ada, connect.NewRequest(in)); err == nil || !strings.Contains(err.Error(), tt.problem) {
				t.Errorf("got %v, want %q", err, tt.problem)
			}
		})
	}
	// Names for values from the data aren't columns, whatever they're called.
	in := newChart(shop)
	in.Config = `{"version": 1, "type": "pie", "slices": {"column": "x", "names": {"column": "Pillar"}}, "value": {"column": "y"}}`
	if _, err := f.ShowNewChart(ada, connect.NewRequest(in)); err != nil {
		t.Errorf("names for slices: %v", err)
	}
	f.runner.queryErr = &glintv1.QueryError{Message: "no such table"}
	if res, err := f.ShowNewChart(ada, connect.NewRequest(newChart(shop))); err != nil || res.Msg.GetError() == nil {
		t.Errorf("got %v, %v", res, err)
	}
	var kept int
	if err := f.pool.QueryRow(t.Context(), `SELECT count(*) FROM shown_charts`).Scan(&kept); err != nil || kept != 1 {
		t.Errorf("%d are kept, %v", kept, err)
	}
}

// CheckColumns knows these three settings. A new one that names a column fails
// here until it knows that too.
func TestTheConfigNamesColumnsOnlyWhereTheyreChecked(t *testing.T) {
	text, err := os.ReadFile("../../../schemas/chart-config.v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var all any
	if err := json.Unmarshal(text, &all); err != nil {
		t.Fatal(err)
	}
	known := map[string]bool{"column": true, "pointName": true, "goal": true}
	// These only mention columns.
	mentions := map[string]bool{"name": true, "label": true, "heading": true, "color": true}
	seen := map[string]bool{}
	var walk func(any)
	walk = func(node any) {
		switch node := node.(type) {
		case []any:
			for _, item := range node {
				walk(item)
			}
		case map[string]any:
			fields, _ := node["properties"].(map[string]any)
			for name, field := range fields {
				about, _ := field.(map[string]any)
				description, _ := about["description"].(string)
				if about["type"] != "string" || !strings.Contains(description, "column") {
					continue
				}
				if seen[name] = true; !known[name] && !mentions[name] {
					t.Errorf("%q could name a column: %s", name, description)
				}
			}
			for _, item := range node {
				walk(item)
			}
		}
	}
	walk(all)
	for name := range known {
		if !seen[name] {
			t.Errorf("no setting called %q names a column", name)
		}
	}
}

// The website reads these, in website/src/features/filters/value.ts.
func TestFilterValuesInALink(t *testing.T) {
	bound := func(value string, inclusive bool) *glintv1.NumberBound {
		return &glintv1.NumberBound{Value: value, Inclusive: inclusive}
	}
	relative := func(kind glintv1.RelativeKind, count int32, unit glintv1.TimeUnit) *glintv1.FilterValue {
		return &glintv1.FilterValue{Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_Relative{
			Relative: &glintv1.RelativeRange{Kind: kind, Count: count, Unit: unit},
		}}}}
	}
	tests := map[string]*glintv1.FilterValue{
		"any":                 {Value: &glintv1.FilterValue_Any{Any: &glintv1.AnyValue{}}},
		"true":                {Value: &glintv1.FilterValue_Boolean{Boolean: &glintv1.BoolValue{Value: true}}},
		"by-week":             {Value: &glintv1.FilterValue_Grain{Grain: &glintv1.TimeGrain{Unit: glintv1.GrainUnit_GRAIN_UNIT_WEEK}}},
		`in:["a & b","<c>"]`:  {Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"a & b", "<c>"}}}},
		`not-in:["x"]`:        {Value: &glintv1.FilterValue_Text{Text: &glintv1.TextValues{Values: []string{"x"}, Negated: true}}},
		"n:[1,9.99)":          {Value: &glintv1.FilterValue_Number{Number: &glintv1.NumberRange{From: bound("1", true), To: bound("9.99", false)}}},
		"n:(5,)":              {Value: &glintv1.FilterValue_Number{Number: &glintv1.NumberRange{From: bound("5", false)}}},
		"last-30-day":         relative(glintv1.RelativeKind_RELATIVE_KIND_LAST, 30, glintv1.TimeUnit_TIME_UNIT_DAY),
		"this-month":          relative(glintv1.RelativeKind_RELATIVE_KIND_THIS, 0, glintv1.TimeUnit_TIME_UNIT_MONTH),
		"previous-quarter":    relative(glintv1.RelativeKind_RELATIVE_KIND_PREVIOUS, 0, glintv1.TimeUnit_TIME_UNIT_QUARTER),
		"all":                 {Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_AllTime{AllTime: &glintv1.AllTime{}}}}},
		"[2026-01-01,2026-2)": {Value: &glintv1.FilterValue_Time{Time: &glintv1.TimeRange{Range: &glintv1.TimeRange_Absolute{Absolute: &glintv1.AbsoluteRange{From: &glintv1.TimeBound{Value: "2026-01-01", Inclusive: true}, To: &glintv1.TimeBound{Value: "2026-2"}}}}}},
	}
	for want, value := range tests {
		address := url.Values{}
		charts.AddToAddress(address, "id", value)
		if got := address.Get("f.id"); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}
