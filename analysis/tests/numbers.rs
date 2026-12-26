//! The numbers on small charts, where they can be checked by hand.

use glint_analysis::analysis::{Analysis, Note, Per, Percentile, Place, analyze};
use glint_analysis::request::{Axis, Problem};
use serde_json::{Value, json};

fn ask(rows: Value, analysis: Value) -> Analysis {
    chart(json!({ "column": "x" }), rows, analysis, false)
}

fn chart(x: Value, rows: Value, analysis: Value, truncated: bool) -> Analysis {
    let request = json!({
        "config": { "version": 1, "type": "series", "x": x, "series": [{ "type": "bar", "column": "y" }], "analysis": analysis },
        "columns": [{ "name": "x", "type": "text" }, { "name": "y", "type": "numeric" }],
        "rows": rows,
        "truncated": truncated,
    });
    analyze(&serde_json::from_value(request).unwrap())
}

fn close(ours: f64, theirs: f64) {
    assert!((ours - theirs).abs() < 1e-9, "{ours} should be {theirs}");
}

#[test]
fn one_value_has_only_a_summary() {
    let answer = ask(json!([["2026-03-01", "12"]]), json!({ "percentiles": [25] }));
    let summary = answer.summary.unwrap();
    assert_eq!((summary.count, summary.average, summary.median, summary.deviation), (1, 12.0, 12.0, None));
    assert_eq!(summary.percentiles, [Percentile { percent: 25.0, value: 12.0 }]);
    assert!(answer.trend.is_none() && answer.range.is_none());
    assert_eq!((answer.values.len(), answer.values[0].low), (1, None));
}

#[test]
fn two_values_have_a_line_and_three_have_a_range() {
    let two = ask(json!([["2026-03-01", "10"], ["2026-03-11", "15"]]), json!(null));
    let trend = two.trend.unwrap();
    assert_eq!((trend.start, trend.end, trend.per), (10.0, 15.0, Per::Day));
    close(trend.slope, 0.5);
    close(trend.share.unwrap(), 0.5);
    assert_eq!((trend.r_squared, trend.r_squared_by_chance), (Some(1.0), 1.0));
    assert!(two.range.is_none());

    let three = ask(json!([["1", "10"], ["2", "13"], ["3", "10"]]), json!(null));
    assert_eq!(three.trend.as_ref().unwrap().r_squared, Some(0.0));
    // What's left is -1, 2, and -1, with one value to spare: 12.706 × √6 × √(4/3).
    let range = three.range.unwrap();
    assert!((range.width - 35.938).abs() < 1e-3, "{}", range.width);
    assert_eq!(range.inside, 3);
    // None of the values is negative, so the range isn't either.
    assert_eq!(three.values[0].low, Some(0.0));
}

#[test]
fn dates_follow_the_time_between_them() {
    // Out of order, with a gap, a time, and an offset.
    let rows =
        json!([["2026-03-11 00:00:00+00", "30"], ["2026-03-01 00:00:00+00", "10"], ["2026-03-02 12:00:00+02", "13"]]);
    let answer = ask(rows, json!(null));
    assert_eq!(answer.axis, Some(Axis::Dates));
    close(answer.trend.unwrap().slope, 2.0);
    let places: Vec<_> = answer.values.iter().map(|v| v.at.as_deref().unwrap()).collect();
    assert_eq!(places, ["2026-03-01 00:00:00+00", "2026-03-02 12:00:00+02", "2026-03-11 00:00:00+00"]);
}

#[test]
fn short_charts_have_a_slope_for_an_hour() {
    let rows = |last: &str| json!([["2026-03-01 06:00", "0"], [last, "96"]]);
    let slope = |last: &str| ask(rows(last), json!(null)).trend.map(|t| (t.per, t.slope)).unwrap();
    assert_eq!(slope("2026-03-01 18:00"), (Per::Hour, 8.0));
    assert_eq!(slope("2026-03-05 18:00").0, Per::Day);
    // A few days are still days.
    assert_eq!(slope("2026-03-02 06:00"), (Per::Day, 96.0));
}

#[test]
fn several_values_at_one_date_are_all_counted() {
    let rows = json!([["2026-03-01", "1"], ["2026-03-01", "3"], ["2026-03-05", "5"], ["2026-03-05", "7"]]);
    let answer = ask(rows, json!(null));
    assert_eq!(answer.summary.unwrap().count, 4);
    close(answer.trend.unwrap().slope, 1.0);
    // With only one date, there's no line, and the range is around the average.
    let one = ask(json!([["2026-03-01", "1"], ["2026-03-01", "3"], ["2026-03-01", "5"]]), json!(null));
    assert!(one.trend.is_none());
    assert!(one.range.is_some());
}

#[test]
fn names_have_a_range_around_the_average_and_no_line() {
    let answer = ask(json!([["North", "10"], [null, "12"], ["South", "14"], ["2026", "12"]]), json!(null));
    assert_eq!(answer.axis, Some(Axis::Names));
    assert!(answer.trend.is_none());
    assert!(answer.values.iter().all(|v| v.trend.is_none() && v.low == answer.values[0].low));
    let middle = f64::midpoint(answer.values[0].low.unwrap(), answer.values[0].high.unwrap());
    close(middle, 12.0);
    assert_eq!(answer.values[1].at, None);
}

#[test]
fn rows_without_a_value_or_a_date_do_not_count() {
    let rows = json!([["2026-03-01", "1"], ["2026-03-02", null], [null, "50"], ["2026-03-03", "3"]]);
    let answer = ask(rows, json!(null));
    assert_eq!(answer.summary.unwrap().average, 2.0);
    assert_eq!(answer.notes, [Note::Nulls { count: 1 }]);
}

#[test]
fn the_last_value_can_be_left_out() {
    let rows = json!([["2026-03-03", "2"], ["2026-03-01", "10"], ["2026-03-02", "12"]]);
    let answer = ask(rows, json!({ "leaveOutLast": true }));
    assert_eq!(answer.summary.unwrap().average, 11.0);
    assert_eq!(answer.values.len(), 2);
    assert_eq!(answer.notes, [Note::LastLeftOut { at: Some("2026-03-03".into()) }]);
    // Never the only one.
    let only = ask(json!([["2026-03-03", "2"]]), json!({ "leaveOutLast": true }));
    assert_eq!((only.summary.unwrap().count, only.notes.len()), (1, 0));
}

#[test]
fn values_that_are_all_the_same_have_no_r_squared() {
    let answer = ask(json!([["1", "0.1"], ["2", "0.1"], ["3", "0.1"], ["4", "0.1"]]), json!(null));
    assert_eq!(answer.trend.unwrap().r_squared, None);
    let range = answer.range.unwrap();
    assert!(range.width < 1e-12 && range.inside == 4);
}

#[test]
fn values_on_a_perfect_line_are_all_inside() {
    let rows: Vec<_> = (0..40).map(|i| json!([i.to_string(), format!("{:.1}", 0.1 + 0.7 * f64::from(i))])).collect();
    let answer = ask(json!(rows), json!(null));
    assert!(answer.trend.unwrap().r_squared.unwrap() > 1.0 - 1e-12);
    assert_eq!(answer.range.unwrap().inside, 40);
}

#[test]
fn an_extreme_value_is_outside() {
    let rows: Vec<_> =
        (0..40).map(|i| json!([i.to_string(), if i == 20 { "90" } else { ["10", "11", "12"][i % 3] }])).collect();
    let answer = ask(json!(rows), json!(null));
    let outside: Vec<_> = answer.values.iter().filter(|v| v.place != Some(Place::Inside)).collect();
    assert_eq!(outside.len(), 1);
    assert_eq!((outside[0].at.as_deref(), outside[0].place), (Some("20"), Some(Place::Above)));
    assert_eq!(answer.range.unwrap().inside, 39);
}

#[test]
fn shares_need_values_that_are_never_negative() {
    let answer = ask(json!([["1", "-5"], ["2", "5"], ["3", "9"]]), json!(null));
    assert_eq!((answer.trend.unwrap().share, answer.range.unwrap().share), (None, None));
    assert!(answer.values[0].low.unwrap() < 0.0);
}

#[test]
fn percentiles_are_put_in_order() {
    let rows: Vec<_> = (0..=100).map(|i| json!([i.to_string(), i.to_string()])).collect();
    let answer = ask(json!(rows), json!({ "percentiles": [90, 25, 90, 0, 120, 97.5] }));
    let found: Vec<_> = answer.summary.unwrap().percentiles.iter().map(|p| (p.percent, p.value)).collect();
    assert_eq!(found, [(25.0, 25.0), (90.0, 90.0), (97.5, 97.5)]);
}

#[test]
fn results_that_were_cut_off_say_so() {
    let answer = chart(json!({ "column": "x" }), json!([["1", "1"], ["2", "2"]]), json!(null), true);
    assert!(answer.trend.is_some());
    assert_eq!(answer.notes, [Note::CutOff]);
}

#[test]
fn what_is_kept_but_no_longer_used_does_nothing() {
    let rows = json!([["2026-03-01", "1"], ["2026-03-05", "3"]]);
    let answer = ask(rows, json!({ "series": 0, "missingDates": "zero", "show": ["outside"] }));
    assert_eq!(answer.summary.unwrap().count, 2);
}

#[test]
fn says_why_there_is_nothing() {
    assert_eq!(ask(json!([]), json!(null)).problem, Some(Problem::Empty));
    assert_eq!(ask(json!([["1", null]]), json!(null)).problem, Some(Problem::Empty));
    assert_eq!(ask(json!([["1", "NaN"]]), json!(null)).problem, Some(Problem::NotNumbers));
    assert_eq!(ask(json!([["1", "1"]]), json!({ "series": 4 })).problem, Some(Problem::Series));
    assert_eq!(chart(json!({ "column": "z" }), json!([["1", "1"]]), json!(null), false).problem, Some(Problem::Column));
}

#[test]
fn each_series_has_the_choices_that_the_chart_keeps_for_it() {
    let ask = |choices: Value| {
        let request = json!({
            "config": {
                "type": "series",
                "x": { "column": "x" },
                "series": [{ "column": "y" }, { "column": "y", "splitBy": { "column": "shop" } }, { "column": "y" }],
                "analysis": {
                    "series": 0, "confidence": 90, "percentiles": [10], "leaveOutLast": true, "show": ["trend"],
                    "others": [
                        { "series": 1, "group": "B", "percentiles": [25], "show": ["trend"] },
                        { "series": 1, "group": "A", "confidence": 99, "show": ["trend"] },
                    ],
                },
            },
            "columns": [{ "name": "x" }, { "name": "y" }, { "name": "shop" }],
            "rows": [["1", "1", "A"], ["2", "2", "B"], ["3", "3", "A"], ["4", "4", "B"]],
            "choices": choices,
        });
        let used = analyze(&serde_json::from_value(request).unwrap()).settings.unwrap();
        assert!(used.leave_out_last);
        (used.series, used.group, used.confidence, used.percentiles)
    };
    let group = |name: &str| Some(name.to_string());
    assert_eq!(ask(json!({})), (0, None, 90, vec![10.0]));
    assert_eq!(ask(json!({ "series": 1 })), (1, group("B"), 95, vec![25.0]));
    assert_eq!(ask(json!({ "series": 1, "group": "A" })), (1, group("A"), 99, vec![]));
    // Without any of its own, it has the first's.
    assert_eq!(ask(json!({ "series": 2 })), (2, None, 90, vec![10.0]));
}
