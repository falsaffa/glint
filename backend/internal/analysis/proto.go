package analysis

import (
	"fmt"
	"time"

	glintv1 "github.com/falsaffa/glint/backend/gen/glint/v1"
)

// The API's names for the codes that the analysis gives. A test checks that
// none is missing.
var (
	reasons = map[string]glintv1.CannotTellReason{
		"chartType":      glintv1.CannotTellReason_CANNOT_TELL_REASON_NOT_A_BAR_OR_LINE_CHART,
		"column":         glintv1.CannotTellReason_CANNOT_TELL_REASON_COLUMN_NOT_IN_RESULTS,
		"series":         glintv1.CannotTellReason_CANNOT_TELL_REASON_SERIES_NOT_IN_RESULTS,
		"notNumbers":     glintv1.CannotTellReason_CANNOT_TELL_REASON_VALUES_ARE_NOT_NUMBERS,
		"empty":          glintv1.CannotTellReason_CANNOT_TELL_REASON_NO_VALUES,
		"noDates":        glintv1.CannotTellReason_CANNOT_TELL_REASON_X_AXIS_HAS_NO_DATES,
		"unreadableDate": glintv1.CannotTellReason_CANNOT_TELL_REASON_UNREADABLE_DATE,
		"repeated":       glintv1.CannotTellReason_CANNOT_TELL_REASON_SEVERAL_VALUES_FOR_ONE_DATE,
		"spacing":        glintv1.CannotTellReason_CANNOT_TELL_REASON_DATES_ARE_UNEVEN,
		"cutOff":         glintv1.CannotTellReason_CANNOT_TELL_REASON_RESULTS_WERE_CUT_OFF,
		"sparse":         glintv1.CannotTellReason_CANNOT_TELL_REASON_MOST_DATES_HAVE_NO_ROW,
		"history":        glintv1.CannotTellReason_CANNOT_TELL_REASON_NOT_ENOUGH_HISTORY,
		"constant":       glintv1.CannotTellReason_CANNOT_TELL_REASON_ALL_VALUES_ARE_THE_SAME,
		"wanders":        glintv1.CannotTellReason_CANNOT_TELL_REASON_VALUES_HAVE_NO_USUAL_LEVEL,
	}
	noteKinds = map[string]glintv1.AnalysisNoteKind{
		"unfinished":     glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_UNFINISHED_DATE_LEFT_OUT,
		"firstPeriod":    glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_FIRST_DATE_MAYBE_CUT_SHORT_LEFT_OUT,
		"missingSkipped": glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_DATES_WITHOUT_ROWS_LEFT_OUT,
		"missingZero":    glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_DATES_WITHOUT_ROWS_COUNTED_AS_ZERO,
		"nulls":          glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_NULLS_LEFT_OUT,
		"closed":         glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_WEEKDAY_NEVER_HAS_A_ROW,
		"cutOff":         glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_RESULTS_WERE_CUT_OFF,
		"latest":         glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_ONLY_LATEST_VALUES_COMPARED,
		"smallCounts":    glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_COUNTS_TOO_SMALL_TO_JUDGE_SINGLE_VALUES,
		"underAYear":     glintv1.AnalysisNoteKind_ANALYSIS_NOTE_KIND_UNDER_A_YEAR_SO_YEARLY_PEAKS_ARE_UNKNOWN,
	}
	steps = map[string]glintv1.ValueStep{
		"hour": glintv1.ValueStep_VALUE_STEP_HOUR, "day": glintv1.ValueStep_VALUE_STEP_DAY,
		"week": glintv1.ValueStep_VALUE_STEP_WEEK, "month": glintv1.ValueStep_VALUE_STEP_MONTH,
	}
	directions = map[string]glintv1.TrendDirection{
		"increasing": glintv1.TrendDirection_TREND_DIRECTION_INCREASING, "decreasing": glintv1.TrendDirection_TREND_DIRECTION_DECREASING,
		"steady": glintv1.TrendDirection_TREND_DIRECTION_STEADY, "unclear": glintv1.TrendDirection_TREND_DIRECTION_NO_CLEAR_TREND,
	}
	ratePeriods = map[string]glintv1.RatePeriod{
		"week": glintv1.RatePeriod_RATE_PERIOD_WEEK, "month": glintv1.RatePeriod_RATE_PERIOD_MONTH, "year": glintv1.RatePeriod_RATE_PERIOD_YEAR,
	}
	comparisons = map[string]glintv1.Comparison{
		"inside": glintv1.Comparison_COMPARISON_AS_EXPECTED, "above": glintv1.Comparison_COMPARISON_HIGHER_THAN_EXPECTED,
		"below": glintv1.Comparison_COMPARISON_LOWER_THAN_EXPECTED,
	}
	patternKinds = map[string]glintv1.PatternKind{
		"weekday": glintv1.PatternKind_PATTERN_KIND_DAY_OF_WEEK, "hour": glintv1.PatternKind_PATTERN_KIND_HOUR_OF_DAY,
		"weekOfMonth": glintv1.PatternKind_PATTERN_KIND_WEEK_OF_MONTH, "month": glintv1.PatternKind_PATTERN_KIND_MONTH_OF_YEAR,
		"quarter": glintv1.PatternKind_PATTERN_KIND_QUARTER_OF_YEAR,
	}
	missingDates = map[string]glintv1.MissingDates{
		"skip": glintv1.MissingDates_MISSING_DATES_LEFT_OUT, "zero": glintv1.MissingDates_MISSING_DATES_COUNTED_AS_ZERO,
	}
)

// MissingDatesFromProto is a choice for a request, empty when it isn't made.
func MissingDatesFromProto(m glintv1.MissingDates) (string, bool) {
	for name, value := range missingDates {
		if value == m {
			return name, true
		}
	}
	return "", m == glintv1.MissingDates_MISSING_DATES_UNSPECIFIED
}

// ToProto writes an analysis for the API. Of the single values, it has only the
// latest and those outside their range, since a chart can have thousands.
func (a *Analysis) ToProto() *glintv1.ChartAnalysis {
	out := &glintv1.ChartAnalysis{OneValuePer: steps[a.Step]}
	if s := a.Settings; s != nil {
		out.ConfidencePercent = int32(s.Confidence)
		out.MissingDates = missingDates[s.MissingDates]
	}
	if a.Problem != "" {
		out.CannotTell = &glintv1.CannotTell{Reason: reasons[a.Problem]}
	} else if l := a.Limit; l != nil {
		out.CannotTell = &glintv1.CannotTell{
			Reason: reasons[l.Code], Date: l.At, HistoryHave: int32(l.Have), HistoryNeed: int32(l.Need),
			DatesMissing: int32(l.Count), DatesTotal: int32(l.Of),
		}
	}
	if s := a.Summary; s != nil {
		out.Summary = &glintv1.ValueSummary{
			Count: int32(s.Count), Average: s.Average, Median: s.Median,
			Lowest:        &glintv1.ValueAt{Value: s.Lowest.Value, At: s.Lowest.At},
			Highest:       &glintv1.ValueAt{Value: s.Highest.Value, At: s.Highest.At},
			MiddleHalfLow: s.MiddleLow, MiddleHalfHigh: s.MiddleHigh, AveragePulledByFewValues: s.Pulled,
		}
	}
	if a.Latest != nil {
		out.LatestPeriod = a.Latest.toProto()
	}
	if t := a.Trend; t != nil {
		out.Trend = &glintv1.ValueTrend{
			Direction: directions[t.Direction], RatePer: ratePeriods[t.Per], Amount: t.Amount.toProto(1), PValue: t.Chance,
		}
		if t.Share != nil {
			out.Trend.Percent = t.Share.toProto(100)
		}
		if t.Overall != nil {
			out.Trend.PercentOverWholeChart = t.Overall.toProto(100)
		}
	}
	if c := a.Change; c != nil {
		out.LastingChange = &glintv1.LastingChange{SinceAbout: c.At, LevelBefore: c.Before, LevelAfter: c.After, Percent: percent(c.Share)}
	}
	for _, p := range a.Patterns {
		// The tab shows the others too, but says that they could be chance.
		if !p.Clear {
			continue
		}
		pattern := &glintv1.ValuePattern{Kind: patternKinds[p.Kind]}
		for _, part := range p.Parts {
			pattern.Parts = append(pattern.Parts, &glintv1.PatternPart{
				Part: partName(p.Kind, part.Part), AmountFromAverage: part.Amount, PercentFromAverage: percent(part.Share),
			})
		}
		out.Patterns = append(out.Patterns, pattern)
	}
	for i, v := range a.Values {
		if i == len(a.Values)-1 {
			out.LatestValue = v.toProto()
		}
		if v.Place != "" {
			out.ValuesCompared++
		}
		if v.Place == "above" || v.Place == "below" {
			out.ValuesOutsideExpected = append(out.ValuesOutsideExpected, v.toProto())
		}
	}
	if a.OutsideByChance != nil {
		out.OutsideExpectedByChance = *a.OutsideByChance
	}
	for _, p := range a.Periods {
		switch p.Kind {
		case "week":
			out.Weeks = append(out.Weeks, p.toProto())
		case "month":
			out.Months = append(out.Months, p.toProto())
		}
	}
	for _, n := range a.Notes {
		note := &glintv1.AnalysisNote{Kind: noteKinds[n.Code], Date: n.At, Count: int32(n.Count), Total: int32(n.Of)}
		if n.Weekday != 0 {
			note.Weekday = partName("weekday", n.Weekday)
		}
		out.Notes = append(out.Notes, note)
	}
	return out
}

func (r Range) toProto(times float64) *glintv1.EstimatedRange {
	return &glintv1.EstimatedRange{Estimate: r.Value * times, Low: r.Low * times, High: r.High * times}
}

func (p Period) toProto() *glintv1.ComparedPeriod {
	return &glintv1.ComparedPeriod{
		From: p.From, To: p.To, Comparison: comparisons[p.Place], Average: p.Average,
		Expected: p.Expected, ExpectedLow: p.Low, ExpectedHigh: p.High, PValue: p.Chance,
		Values: int32(p.Count), ValuesIfComplete: int32(p.Of),
	}
}

func (v Judged) toProto() *glintv1.ComparedValue {
	return &glintv1.ComparedValue{
		Date: v.At, Value: v.Value, Comparison: comparisons[v.Place], Expected: v.Expected,
		ExpectedLow: v.Low, ExpectedHigh: v.High, FarOutside: v.Far, DateHadNoRow: v.Filled,
	}
}

func percent(share *float64) *float64 {
	if share == nil {
		return nil
	}
	p := *share * 100
	return &p
}

func partName(kind string, part int) string {
	switch kind {
	case "weekday":
		// 7 is Sunday, which Go counts as 0.
		return time.Weekday(part % 7).String()
	case "hour":
		return fmt.Sprintf("%02d:00", part)
	case "weekOfMonth":
		if part == 5 {
			return "days 29 to the end"
		}
		return fmt.Sprintf("days %d to %d", part*7-6, part*7)
	case "quarter":
		return fmt.Sprintf("Q%d", part)
	}
	return time.Month(part).String()
}
