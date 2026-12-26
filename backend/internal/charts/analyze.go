package charts

import (
	"context"
	"encoding/json"

	"connectrpc.com/connect"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
	"github.com/falsaffa/glint/backend/internal/analysis"
)

// maxListedSeries is the most series an analysis lists. A split by something
// like a customer can have thousands.
const maxListedSeries = 100

// maxPercentiles is as many as a chart can keep.
const maxPercentiles = 10

// AnalyzeChart runs a saved chart and works out the numbers behind it, with the
// same math as the website's Analyze tab. Neither the rows nor the answer are
// kept.
func (s *Service) AnalyzeChart(ctx context.Context, req *connect.Request[glintv1.AnalyzeChartRequest]) (*connect.Response[glintv1.AnalyzeChartResponse], error) {
	const action = "analyze chart"
	choices := analysis.Choices{
		Group: req.Msg.Group, Confidence: int(req.Msg.ConfidencePercent),
		Percentiles: req.Msg.Percentiles, LeaveOutLast: req.Msg.LeaveOutLastValue,
	}
	switch choices.Confidence {
	case 0, 90, 95, 99:
	default:
		return nil, invalid("The confidence can be 90, 95, or 99.")
	}
	if len(choices.Percentiles) > maxPercentiles {
		return nil, invalid("There can be up to 10 percentiles.")
	}
	for _, p := range choices.Percentiles {
		// Written so that NaN isn't one either.
		if !(p >= 0.1 && p <= 99.9) {
			return nil, invalid("Percentiles can be from 0.1 to 99.9.")
		}
	}
	if req.Msg.Series != nil {
		if *req.Msg.Series < 0 {
			return nil, invalid("Series are counted from 0.")
		}
		series := int(*req.Msg.Series)
		choices.Series = &series
	}

	c, result, queryErr, err := s.run(ctx, action, req.Msg.ChartId, req.Msg.Filters)
	switch {
	case err != nil:
		return nil, err
	case queryErr != nil:
		return connect.NewResponse(&glintv1.AnalyzeChartResponse{Outcome: &glintv1.AnalyzeChartResponse_Error{Error: queryErr}}), nil
	}
	request := AnalysisRequest(c.Config, result)
	request.Choices = choices
	answer, err := analysis.Run(ctx, request)
	if err != nil {
		return nil, fail(action, err)
	}

	out := answer.ToProto()
	all := listSeries(request)
	if used := answer.Settings; used != nil {
		out.Series = &glintv1.AnalyzedSeries{Index: int32(used.Series), Group: used.Group}
		for _, one := range all {
			if one.Index == out.Series.Index {
				out.Series.Column = one.Column
				break
			}
		}
	}
	out.AllSeries, out.AllSeriesCount = all[:min(len(all), maxListedSeries)], int32(len(all))
	return connect.NewResponse(&glintv1.AnalyzeChartResponse{Outcome: &glintv1.AnalyzeChartResponse_Analysis{Analysis: out}}), nil
}

// AnalysisRequest asks about a chart and what its query returned, with whatever
// choices the chart keeps.
func AnalysisRequest(config string, result *glintv1.QueryResult) analysis.Request {
	request := analysis.Request{
		Config: json.RawMessage(config), Truncated: result.Truncated,
		Columns: make([]analysis.Column, len(result.Columns)), Rows: make([][]*string, len(result.Rows)),
	}
	for i, column := range result.Columns {
		request.Columns[i] = analysis.Column{Name: column.Name, Type: column.Type}
	}
	for i, row := range result.Rows {
		request.Rows[i] = make([]*string, len(row.Values))
		for j, value := range row.Values {
			request.Rows[i][j] = value.Text
		}
	}
	return request
}

// listSeries lists what a chart draws: its series, each group of a split one
// apart, in the order of the rows. Other types of chart have none, and the
// analysis says so.
func listSeries(request analysis.Request) []*glintv1.AnalyzedSeries {
	var config struct {
		Type   string
		Series []struct {
			Column  string
			SplitBy *struct{ Column string }
		}
	}
	if json.Unmarshal(request.Config, &config) != nil || config.Type != "series" {
		return nil
	}
	var out []*glintv1.AnalyzedSeries
	for i, series := range config.Series {
		if series.SplitBy == nil {
			out = append(out, &glintv1.AnalyzedSeries{Index: int32(i), Column: series.Column})
			continue
		}
		for _, group := range groups(request, series.SplitBy.Column) {
			out = append(out, &glintv1.AnalyzedSeries{Index: int32(i), Column: series.Column, Group: &group})
		}
	}
	return out
}

// groups are the values a column has, each once. Null is "null", as in configs.
func groups(request analysis.Request, column string) []string {
	var out []string
	for i, c := range request.Columns {
		if c.Name != column {
			continue
		}
		seen := map[string]bool{}
		for _, row := range request.Rows {
			name := "null"
			if row[i] != nil {
				name = *row[i]
			}
			if !seen[name] {
				seen[name] = true
				out = append(out, name)
			}
		}
		break
	}
	return out
}
