package charts_test

import (
	"encoding/json"
	"fmt"
	"math"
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
			chart := f.create(t, ada, folder, &glintv1.ChartInput{
				Name: e.Name, ConnectionId: conn, Query: "SELECT 1", Config: string(e.Request.Config),
			})
			req := &glintv1.AnalyzeChartRequest{
				ChartId: chart.Id, ConfidencePercent: int32(e.Request.Choices.Confidence), Group: e.Request.Choices.Group,
				Percentiles: e.Request.Choices.Percentiles, LeaveOutLastValue: e.Request.Choices.LeaveOutLast,
			}
			if series := e.Request.Choices.Series; series != nil {
				index := int32(*series)
				req.Series = &index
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
	input := filtered(conn, orderDate())
	input.Config = `{"version":1,"type":"series","x":{"column":"day"},"series":[
		{"type":"line","column":"target"},{"type":"line","column":"sales","splitBy":{"column":"shop"}}],
		"analysis":{"series":1,"group":"null","confidence":90,"percentiles":[25,75],"show":["range"]}}`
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
	if s := got.Series; s.Index != 1 || s.Column != "sales" || s.GetGroup() != "null" || got.Range.GetMeantToHoldPercent() != 90 ||
		got.Summary.Average < 200 || got.Summary.Count != 60 || len(got.Summary.Percentiles) != 2 {
		t.Errorf("got %v", got)
	}
	var all []string
	for _, s := range got.AllSeries {
		all = append(all, fmt.Sprint(s.Index, s.Column, s.GetGroup()))
	}
	if want := []string{"0target", "1salesLeeds", "1salesnull"}; !slices.Equal(all, want) || got.AllSeriesCount != 3 {
		t.Errorf("got series %v, want %v", all, want)
	}

	leaveOut := true
	got = analyze(&glintv1.AnalyzeChartRequest{
		Group: text("Leeds"), ConfidencePercent: 99, Percentiles: []float64{90}, LeaveOutLastValue: &leaveOut,
	}).GetAnalysis()
	if got.Series.GetGroup() != "Leeds" || got.Range.GetMeantToHoldPercent() != 99 || got.Summary.Average > 200 || got.Summary.Count != 59 ||
		len(got.Summary.Percentiles) != 1 || got.Summary.Percentiles[0].Percent != 90 {
		t.Errorf("got %v", got)
	}
	if len(got.Notes) != 1 || got.Notes[0].Kind != glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_LAST_VALUE_LEFT_OUT || got.Notes[0].GetAt() != "2026-11-05" {
		t.Errorf("got notes %v", got.Notes)
	}
	// The target is there once for each shop, and each of them counts.
	first := int32(0)
	got = analyze(&glintv1.AnalyzeChartRequest{Series: &first}).GetAnalysis()
	if got.Series.Column != "target" || got.Summary.GetCount() != 120 || got.TrendLine == nil || got.TrendLine.RSquared != nil {
		t.Errorf("got %v", got)
	}
	// It says which there are when there's no such one.
	got = analyze(&glintv1.AnalyzeChartRequest{Group: text("Bath")}).GetAnalysis()
	if got.CannotAnalyze != glintv1.CannotAnalyzeReason_CANNOT_ANALYZE_REASON_SERIES_NOT_IN_RESULTS || len(got.AllSeries) != 3 {
		t.Errorf("got %v", got)
	}

	// Filters apply as when it's run.
	analyze(&glintv1.AnalyzeChartRequest{Filters: []*glintv1.ChartFilterValue{{FilterId: orderDate().Id, Value: &glintv1.ChartFilterValue_Any{Any: &glintv1.AnyValue{}}}}})
	if r := f.runner.runs[len(f.runner.runs)-1]; r.connectionID != conn || r.sql != filteredSQL || len(r.values) != 1 {
		t.Errorf("ran %+v", r)
	}

	// Results that were cut off still have numbers, and it says that they were.
	f.runner.result.Truncated = true
	got = analyze(&glintv1.AnalyzeChartRequest{}).GetAnalysis()
	if len(got.Notes) != 1 || got.Notes[0].Kind != glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_RESULTS_WERE_CUT_OFF || got.Summary == nil {
		t.Errorf("got %v", got)
	}

	f.runner.queryErr = &glintv1.QueryError{Message: "no such table"}
	if got := analyze(&glintv1.AnalyzeChartRequest{}); got.GetError().GetMessage() != "no such table" {
		t.Errorf("got %v", got)
	}

	below := int32(-1)
	for name, req := range map[string]*glintv1.AnalyzeChartRequest{
		"an odd confidence":        {ChartId: chart.Id, ConfidencePercent: 80},
		"a series below 0":         {ChartId: chart.Id, Series: &below},
		"a percentile past 99.9":   {ChartId: chart.Id, Percentiles: []float64{25, 100}},
		"a percentile of nothing":  {ChartId: chart.Id, Percentiles: []float64{math.NaN()}},
		"more than 10 percentiles": {ChartId: chart.Id, Percentiles: []float64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}},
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
