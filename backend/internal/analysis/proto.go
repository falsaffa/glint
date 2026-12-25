package analysis

import (
	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// The API's names for the codes that the analysis gives. A test checks that
// none is missing.
var (
	reasons = map[string]glintv1.CannotAnalyzeReason{
		"chartType":  glintv1.CannotAnalyzeReason_CANNOT_ANALYZE_REASON_NOT_A_BAR_OR_LINE_CHART,
		"column":     glintv1.CannotAnalyzeReason_CANNOT_ANALYZE_REASON_COLUMN_NOT_IN_RESULTS,
		"series":     glintv1.CannotAnalyzeReason_CANNOT_ANALYZE_REASON_SERIES_NOT_IN_RESULTS,
		"notNumbers": glintv1.CannotAnalyzeReason_CANNOT_ANALYZE_REASON_VALUES_ARE_NOT_NUMBERS,
		"empty":      glintv1.CannotAnalyzeReason_CANNOT_ANALYZE_REASON_NO_VALUES,
	}
	noteKinds = map[string]glintv1.AnalysisNoteKind{
		"nulls":       glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_NULLS_LEFT_OUT,
		"lastLeftOut": glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_LAST_VALUE_LEFT_OUT,
		"cutOff":      glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_RESULTS_WERE_CUT_OFF,
	}
	axes = map[string]glintv1.XAxisValues{
		"dates":   glintv1.XAxisValues_X_AXIS_VALUES_DATES,
		"numbers": glintv1.XAxisValues_X_AXIS_VALUES_NUMBERS,
		"names":   glintv1.XAxisValues_X_AXIS_VALUES_NAMES,
	}
	slopes = map[string]glintv1.SlopePer{
		"hour": glintv1.SlopePer_SLOPE_PER_HOUR,
		"day":  glintv1.SlopePer_SLOPE_PER_DAY,
		"one":  glintv1.SlopePer_SLOPE_PER_ONE_ON_X,
	}
)

// ToProto writes an analysis for the API. Of the single values, it has only
// those outside the range, since a chart can have thousands.
func (a *Analysis) ToProto() *glintv1.ChartAnalysis {
	out := &glintv1.ChartAnalysis{CannotAnalyze: reasons[a.Problem], XAxisHolds: axes[a.Axis]}
	for _, n := range a.Notes {
		out.Notes = append(out.Notes, &glintv1.AnalysisNote{Kind: noteKinds[n.Code], Count: int32(n.Count), At: n.At})
	}
	if s := a.Summary; s != nil {
		out.Summary = &glintv1.ValueSummary{
			Count: int32(s.Count), Average: s.Average, Median: s.Median, StandardDeviation: s.Deviation,
			Lowest:  &glintv1.ValueAt{Value: s.Lowest.Value, At: s.Lowest.At},
			Highest: &glintv1.ValueAt{Value: s.Highest.Value, At: s.Highest.At},
		}
		for _, p := range s.Percentiles {
			out.Summary.Percentiles = append(out.Summary.Percentiles, &glintv1.ValuePercentile{Percent: p.Percent, Value: p.Value})
		}
	}
	if t := a.Trend; t != nil {
		out.TrendLine = &glintv1.TrendLine{
			Start: t.Start, End: t.End, PercentFromStartToEnd: percent(t.Share),
			Slope: t.Slope, SlopePer: slopes[t.Per], RSquared: t.RSquared, RSquaredByChance: t.RSquaredByChance,
		}
	}
	if r := a.Range; r != nil && a.Settings != nil {
		out.Range = &glintv1.ValueRange{
			MeantToHoldPercent: int32(a.Settings.Confidence), WidthEitherWay: r.Width,
			WidthPercentOfAverage: percent(r.Share), ValuesInside: int32(r.Inside),
		}
	}
	for _, v := range a.Values {
		if (v.Place == "above" || v.Place == "below") && v.Low != nil && v.High != nil {
			out.ValuesOutsideRange = append(out.ValuesOutsideRange, &glintv1.ValueOutsideRange{
				At: v.At, Value: v.Value, RangeLow: *v.Low, RangeHigh: *v.High,
			})
		}
	}
	return out
}

func percent(share *float64) *float64 {
	if share == nil {
		return nil
	}
	p := *share * 100
	return &p
}
