package charts_test

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"testing"
	"time"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/analysis"
)

func result(columns []analysis.Column, rows [][]*string) *glintv1.QueryResult {
	out := &glintv1.QueryResult{}
	for _, c := range columns {
		out.Columns = append(out.Columns, &glintv1.ResultColumn{Name: c.Name, Type: c.Type})
	}
	for _, row := range rows {
		values := make([]*glintv1.ResultValue, len(row))
		for i, text := range row {
			values[i] = &glintv1.ResultValue{Text: text}
		}
		out.Rows = append(out.Rows, &glintv1.ResultRow{Values: values})
	}
	return out
}

// The website recorded these answers, so AI apps get what the Analyze tab shows.
func TestAnalyzingAChartGivesTheWebsitesAnswers(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	folder, conn := f.myFolder(t, ada), f.connection(t, "Shop")

	text, err := os.ReadFile("../analysis/testdata/examples.json")
	if err != nil {
		t.Fatal(err)
	}
	var examples []struct {
		Name    string
		Request analysis.Request
		Answer  analysis.Analysis
	}
	if err := json.Unmarshal(text, &examples); err != nil {
		t.Fatal(err)
	}
	for _, e := range examples {
		t.Run(e.Name, func(t *testing.T) {
			f.runner.result = result(e.Request.Columns, e.Request.Rows)
			// Those without a time are about days long over.
			f.runner.now = time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
			if e.Request.Now != "" {
				if f.runner.now, err = time.Parse("2006-01-02T15:04", e.Request.Now); err != nil {
					t.Fatal(err)
				}
			}
			chart := f.create(t, ada, folder, &glintv1.ChartInput{
				Name: e.Name, ConnectionId: conn, Sql: "SELECT 1", Config: string(e.Request.Config),
			})
			req := &glintv1.AnalyzeChartRequest{
				ChartId: chart.Id, ConfidencePercent: int32(e.Request.Choices.Confidence), Group: e.Request.Choices.Group,
			}
			res, err := f.AnalyzeChart(ada, connect.NewRequest(req))
			if err != nil {
				t.Fatal(err)
			}
			got := proto.CloneOf(res.Msg.GetAnalysis())
			if got.GetSeries().GetColumn() == "" || len(got.AllSeries) == 0 {
				t.Errorf("got series %v of %v", got.Series, got.AllSeries)
			}
			// Everything else comes from the recorded answer.
			got.Series, got.AllSeries, got.AllSeriesCount = nil, nil, 0
			if want := e.Answer.ToProto(); !proto.Equal(got, want) {
				t.Errorf("got %v\nwant %v", got, want)
			}
		})
	}
}

func TestAnalyzingPartOfAChart(t *testing.T) {
	f := newFixture(t)
	ada := f.signIn(t, "ada")
	conn := f.connection(t, "Shop")
	text := func(s string) *string { return &s }
	var rows [][]*string
	for day := range 60 {
		date := time.Date(2026, 9, 7, 0, 0, 0, 0, time.UTC).AddDate(0, 0, day).Format(time.DateOnly)
		for i, shop := range []*string{text("Leeds"), nil} {
			rows = append(rows, []*string{&date, shop, text(fmt.Sprint(100*(i+1) + day*day%11)), text("5")})
		}
	}
	f.runner.result = result([]analysis.Column{{Name: "day", Type: "date"}, {Name: "shop", Type: "text"}, {Name: "sales", Type: "int8"}, {Name: "target", Type: "int8"}}, rows)
	f.runner.now = time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC)
	input := filtered(conn, orderDate())
	input.Config = `{"version":1,"type":"series","x":{"column":"day"},"series":[
		{"type":"line","column":"target"},{"type":"line","column":"sales","splitBy":{"column":"shop"}}],
		"analysis":{"series":1,"group":"null","confidence":90,"show":["range"]}}`
	chart := f.create(t, ada, f.myFolder(t, ada), input)
	analyze := func(req *glintv1.AnalyzeChartRequest) *glintv1.AnalyzeChartResponse {
		t.Helper()
		req.ChartId = chart.Id
		res, err := f.AnalyzeChart(ada, connect.NewRequest(req))
		if err != nil {
			t.Fatal(err)
		}
		return res.Msg
	}

	// What the chart keeps comes first.
	got := analyze(&glintv1.AnalyzeChartRequest{}).GetAnalysis()
	if s := got.Series; s.Index != 1 || s.Column != "sales" || s.GetGroup() != "null" || got.ConfidencePercent != 90 || got.Summary.Average < 200 {
		t.Errorf("got %v", got)
	}
	var all []string
	for _, s := range got.AllSeries {
		all = append(all, fmt.Sprint(s.Index, s.Column, s.GetGroup()))
	}
	if want := []string{"0target", "1salesLeeds", "1salesnull"}; !slices.Equal(all, want) || got.AllSeriesCount != 3 {
		t.Errorf("got series %v, want %v", all, want)
	}

	got = analyze(&glintv1.AnalyzeChartRequest{
		Group: text("Leeds"), ConfidencePercent: 99, MissingDates: glintv1.MissingDates_MISSING_DATES_COUNTED_AS_ZERO,
	}).GetAnalysis()
	if got.Series.GetGroup() != "Leeds" || got.ConfidencePercent != 99 || got.Summary.Average > 200 ||
		got.MissingDates != glintv1.MissingDates_MISSING_DATES_COUNTED_AS_ZERO {
		t.Errorf("got %v", got)
	}
	// The target is there once for each shop.
	first := int32(0)
	got = analyze(&glintv1.AnalyzeChartRequest{Series: &first}).GetAnalysis()
	if got.Series.Column != "target" || got.CannotTell.GetReason() != glintv1.CannotTellReason_CANNOT_TELL_REASON_SEVERAL_VALUES_FOR_ONE_DATE {
		t.Errorf("got %v", got)
	}
	// It says which there are when there's no such one.
	got = analyze(&glintv1.AnalyzeChartRequest{Group: text("Bath")}).GetAnalysis()
	if got.CannotTell.GetReason() != glintv1.CannotTellReason_CANNOT_TELL_REASON_SERIES_NOT_IN_RESULTS || len(got.AllSeries) != 3 {
		t.Errorf("got %v", got)
	}

	// Filters apply as when it's run.
	analyze(&glintv1.AnalyzeChartRequest{Filters: []*glintv1.ChartFilterValue{{FilterId: orderDate().Id, Value: &glintv1.ChartFilterValue_Any{Any: &glintv1.AnyValue{}}}}})
	if r := f.runner.runs[len(f.runner.runs)-1]; r.connectionID != conn || r.sql != filteredSQL || len(r.values) != 1 {
		t.Errorf("ran %+v", r)
	}

	// Results that were cut off could say anything.
	f.runner.result.Truncated = true
	if got := analyze(&glintv1.AnalyzeChartRequest{}).GetAnalysis(); got.CannotTell.GetReason() != glintv1.CannotTellReason_CANNOT_TELL_REASON_RESULTS_WERE_CUT_OFF {
		t.Errorf("got %v", got)
	}

	f.runner.queryErr = &glintv1.QueryError{Message: "no such table"}
	if got := analyze(&glintv1.AnalyzeChartRequest{}); got.GetError().GetMessage() != "no such table" {
		t.Errorf("got %v", got)
	}

	below := int32(-1)
	for name, req := range map[string]*glintv1.AnalyzeChartRequest{
		"an odd confidence":  {ChartId: chart.Id, ConfidencePercent: 80},
		"a series below 0":   {ChartId: chart.Id, Series: &below},
		"unknown dates rule": {ChartId: chart.Id, MissingDates: 9},
	} {
		if _, err := f.AnalyzeChart(ada, connect.NewRequest(req)); connect.CodeOf(err) != connect.CodeInvalidArgument {
			t.Errorf("%s gave %v", name, err)
		}
	}
}

func TestAnalyzingNeedsAccessToTheChart(t *testing.T) {
	f := newFixture(t)
	ada, bo := f.signIn(t, "ada"), f.signIn(t, "bo")
	chart := f.create(t, ada, f.myFolder(t, ada), filtered(f.connection(t, "Shop")))
	if _, err := f.AnalyzeChart(bo, connect.NewRequest(&glintv1.AnalyzeChartRequest{ChartId: chart.Id})); connect.CodeOf(err) != connect.CodeNotFound {
		t.Errorf("someone else's private chart gave %v", err)
	}
	if len(f.runner.runs) != 0 {
		t.Errorf("ran %+v", f.runner.runs)
	}
}
