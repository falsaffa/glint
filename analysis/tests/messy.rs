//! What happens with data that isn't simple.

use glint_analysis::analysis::{Analysis, Direction, Pattern, PatternKind, PeriodKind, Place, analyze};
use glint_analysis::dates;
use glint_analysis::made_up::{Chance, Noise, request, values};
use glint_analysis::request::{Problem, Request};
use glint_analysis::timeline::{Limit, Note, Step};
use serde_json::{Value, json};

fn days(count: usize) -> Vec<Option<f64>> {
    values(&mut Chance::new(3), Noise::Plain(0.0), Step::Day, count).into_iter().map(Some).collect()
}

fn ask(config: Value, columns: Value, rows: Value, more: Value) -> Analysis {
    let mut request = json!({ "config": config, "columns": columns, "rows": rows });
    for (key, value) in more.as_object().unwrap() {
        request[key] = value.clone();
    }
    analyze(&serde_json::from_value::<Request>(request).unwrap())
}

fn line(x: &str) -> Value {
    json!({ "type": "series", "x": { "column": x }, "series": [{ "type": "bar", "column": "n" }] })
}

fn columns(x: &str, kind: &str) -> Value {
    json!([{ "name": x, "type": kind }, { "name": "n", "type": "int8" }])
}

#[test]
fn categories_have_a_summary_only() {
    let a = ask(
        line("region"),
        columns("region", "text"),
        json!([["North", "10"], ["South", "20"], ["East", null], ["West", "90"]]),
        json!({}),
    );
    assert_eq!(a.limit, Some(Limit::NoDates));
    let s = a.summary.unwrap();
    assert_eq!((s.count, s.average, s.median, s.pulled), (3, 40.0, 20.0, true));
    assert_eq!((s.lowest.at.as_deref(), s.highest.at.as_deref()), (Some("North"), Some("West")));
}

#[test]
fn dates_are_compared_on_bar_charts_too() {
    let mut r = request(Step::Day, &days(60), 95);
    r.config["series"][0]["type"] = json!("bar");
    let a = analyze(&r);
    assert_eq!(a.step, Some(Step::Day));
    assert_eq!(a.values.len(), 60);
}

#[test]
fn dates_from_bigquery_are_compared_too() {
    for (kind, clock) in [("date", ""), ("datetime", " 00:00:00"), ("timestamp", " 00:00:00+00")] {
        let config =
            json!({ "type": "series", "x": { "column": "day" }, "series": [{ "type": "line", "column": "sales" }] });
        let columns = json!([{ "name": "day", "type": kind }, { "name": "sales", "type": "float64" }]);
        let rows: Vec<_> = (0..60)
            .map(|i| {
                json!([format!("2026-{:02}-{:02}{clock}", 9 + i / 30, 1 + i % 30), (100 + i * i % 11).to_string()])
            })
            .collect();
        let a = ask(config, columns, json!(rows), json!({}));
        assert_eq!((a.limit, a.step, a.latest.is_some()), (None, Some(Step::Day), true), "{kind}");
    }
}

#[test]
fn a_day_that_is_not_over_is_left_out() {
    let mut r = request(Step::Day, &days(60), 95);
    r.now = Some("2026-07-30T18:00".into());
    let a = analyze(&r);
    assert_eq!(a.notes[0], Note::Unfinished { at: "2026-07-30".into() });
    assert_eq!(a.values.len(), 59);
    assert_eq!(a.latest.unwrap().to, "2026-07-29");
}

#[test]
fn the_first_month_may_be_cut_short() {
    let y: Vec<_> = values(&mut Chance::new(1), Noise::Plain(0.0), Step::Month, 30).into_iter().map(Some).collect();
    let a = analyze(&request(Step::Month, &y, 95));
    assert_eq!(a.notes[0], Note::FirstPeriod { at: "2026-06-01".into() });
    assert_eq!(a.values.len(), 29);
}

#[test]
fn missing_days_are_left_out_or_count_as_zero() {
    let mut y = days(90);
    for i in [10, 11, 40] {
        y[i] = None;
    }
    let mut r = request(Step::Day, &y, 95);
    let a = analyze(&r);
    assert!(a.notes.contains(&Note::MissingSkipped { count: 3, of: 90 }));
    assert_eq!(a.values.len(), 87);
    r.config["analysis"] = json!({ "series": 0, "missingDates": "zero", "show": [] });
    let a = analyze(&r);
    assert!(a.notes.contains(&Note::MissingZero { count: 3, of: 90 }));
    assert_eq!(a.values.len(), 90);
    assert!(a.values[10].filled && a.values[10].far && a.values[10].place == Some(Place::Below));
}

#[test]
fn a_closed_weekday_is_noticed() {
    let y: Vec<_> = days(60).into_iter().enumerate().map(|(i, v)| v.filter(|_| i % 7 != 6)).collect();
    let a = analyze(&request(Step::Day, &y, 95));
    assert!(a.notes.contains(&Note::Closed { weekday: 7 }));
    let latest = a.latest.unwrap();
    assert_eq!((latest.count, latest.of), (6, 7));
}

#[test]
fn nulls_are_left_out() {
    let mut r = request(Step::Day, &days(60), 95);
    r.rows[5][1] = None;
    let a = analyze(&r);
    assert!(a.notes.contains(&Note::Nulls { count: 1 }));
    assert_eq!(a.values.len(), 59);
}

#[test]
fn dates_that_repeat_or_vary_in_length_have_a_summary_only() {
    let mut r = request(Step::Day, &days(60), 95);
    let again = r.rows[4].clone();
    r.rows.push(again);
    let a = analyze(&r);
    assert_eq!(a.limit, Some(Limit::Repeated { at: "2026-06-05".into() }));
    assert_eq!(a.summary.unwrap().count, 61);
    for (kind, dates) in [
        ("timestamp", ["2026-01-05 10:00", "2026-01-20 10:14", "2026-02-10 09:00"]),
        ("date", ["2026-01-01", "2026-04-01", "2026-07-01"]),
        ("date", ["2024-01-01", "2025-01-01", "2026-01-01"]),
    ] {
        let rows: Vec<_> = dates.iter().map(|d| json!([d, "5"])).collect();
        assert_eq!(
            ask(line("at"), columns("at", kind), json!(rows), json!({})).limit,
            Some(Limit::Spacing),
            "{dates:?}"
        );
    }
}

#[test]
fn an_hour_that_comes_twice_when_clocks_go_back_is_no_mistake() {
    let y: Vec<_> = values(&mut Chance::new(1), Noise::Plain(0.0), Step::Hour, 800).into_iter().map(Some).collect();
    let mut r = request(Step::Hour, &y, 95);
    let mut again = r.rows[25].clone();
    r.rows[25][0] = Some(format!("{}:00-04", r.rows[25][0].as_ref().unwrap()));
    again[0] = Some(format!("{}:00-05", again[0].as_ref().unwrap()));
    r.rows.insert(26, again);
    assert_eq!(analyze(&r).limit, None);
}

#[test]
fn a_result_that_was_cut_off_has_a_summary_only() {
    let mut r = request(Step::Day, &days(90), 95);
    r.truncated = true;
    let a = analyze(&r);
    assert_eq!((a.limit, a.notes.contains(&Note::CutOff)), (Some(Limit::CutOff), true));
    assert!(a.summary.is_some() && a.trend.is_none() && a.latest.is_none());
}

#[test]
fn too_few_dates_say_how_many_are_needed() {
    assert_eq!(analyze(&request(Step::Day, &days(19), 95)).limit, Some(Limit::History { have: 19, need: 28 }));
    let y: Vec<_> = days(90).into_iter().enumerate().map(|(i, v)| v.filter(|_| i % 3 == 0)).collect();
    assert_eq!(analyze(&request(Step::Day, &y, 95)).limit, Some(Limit::Sparse { count: 58, of: 88 }));
}

#[test]
fn only_the_latest_values_of_a_very_long_chart_are_compared() {
    let a = analyze(&request(Step::Day, &days(2_100), 95));
    assert!(a.notes.contains(&Note::Latest { count: 2_000 }));
    assert_eq!((a.values.len(), a.summary.unwrap().count), (2_000, 2_000));
}

#[test]
fn small_counts_have_no_single_different_values() {
    let y: Vec<_> = values(&mut Chance::new(1), Noise::Count(1.0), Step::Day, 90).into_iter().map(Some).collect();
    let a = analyze(&request(Step::Day, &y, 95));
    assert!(a.notes.contains(&Note::SmallCounts));
    assert!(a.values.iter().all(|v| v.place.is_none() && v.low.is_none() && !v.far));
    assert!(a.latest.is_some());
}

#[test]
fn the_same_value_every_day() {
    let a = analyze(&request(Step::Day, &vec![Some(120.0); 60], 95));
    assert_eq!(a.limit, Some(Limit::Constant));
}

#[test]
fn a_perfectly_straight_line_has_nothing_outside() {
    let y: Vec<_> = (0..60).map(|i| Some(100.0 + 3.0 * f64::from(i))).collect();
    let a = analyze(&request(Step::Day, &y, 95));
    if a.limit.is_none() {
        assert_eq!(a.trend.unwrap().direction, Direction::Increasing);
        assert!(a.values.iter().all(|v| v.place == Some(Place::Inside)));
    }
}

#[test]
fn negative_values_work_without_shares() {
    let y: Vec<_> = days(90).into_iter().map(|v| v.map(|v| v - 1000.0)).collect();
    let a = analyze(&request(Step::Day, &y, 95));
    assert_eq!(a.limit, None);
    assert_eq!(a.trend.unwrap().share, None);
}

#[test]
fn ranges_never_go_below_zero_for_values_that_never_do() {
    let y: Vec<_> = values(&mut Chance::new(1), Noise::Count(6.0), Step::Day, 90).into_iter().map(Some).collect();
    let a = analyze(&request(Step::Day, &y, 99));
    assert!(a.values.iter().all(|v| v.low.unwrap() >= 0.0));
}

/// Daily values from June 1, 2026, each multiplied by what `change` says for its month and day.
fn dated(count: usize, change: impl Fn(i64, i64) -> f64) -> Vec<Option<f64>> {
    let first = dates::days(2026, 6, 1);
    days(count)
        .into_iter()
        .enumerate()
        .map(|(i, v)| {
            let (_, month, day) = dates::date(first + i as i64);
            v.map(|v| v * change(month, day))
        })
        .collect()
}

fn pattern(a: &Analysis, kind: PatternKind) -> &Pattern {
    a.patterns.iter().find(|p| p.kind == kind).unwrap()
}

fn shares(pattern: &Pattern) -> Vec<f64> {
    pattern.parts.iter().map(|p| p.share.unwrap()).collect()
}

#[test]
fn weekdays_and_weeks_of_the_month_are_found() {
    let a = analyze(&request(Step::Day, &dated(180, |_, day| if day > 21 { 1.25 } else { 1.0 }), 95));
    let weekdays = pattern(&a, PatternKind::Weekday);
    assert!(weekdays.clear && weekdays.repeats);
    assert!((shares(weekdays)[6] + 0.18).abs() < 0.06 && (shares(weekdays)[5] - 0.15).abs() < 0.06);
    let weeks = pattern(&a, PatternKind::WeekOfMonth);
    assert!(weeks.clear && weeks.repeats);
    assert_eq!(weeks.parts.iter().map(|p| p.part).collect::<Vec<_>>(), [1, 2, 3, 4, 5]);
    let share = shares(weeks);
    assert!(share[..3].iter().all(|s| *s < -0.05) && share[3..].iter().all(|s| *s > 0.08), "{share:?}");
}

#[test]
fn differences_match_ordinary_averages() {
    let average = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    // Two days far lower than the others, as for a shop that's quiet on weekends.
    for weekend in [[1.0, 1.0], [0.3, 0.1]] {
        for noise in [Noise::Plain(0.0), Noise::Percentage(0.1), Noise::Percentage(0.25)] {
            let charts = 60;
            let mut off = [0.0; 7];
            for seed in 0..charts {
                let y: Vec<f64> = values(&mut Chance::new(seed), noise, Step::Day, 182)
                    .into_iter()
                    .enumerate()
                    .map(|(i, v)| if i % 7 >= 5 { v * weekend[i % 7 - 5] } else { v })
                    .collect();
                let a = analyze(&request(Step::Day, &y.iter().copied().map(Some).collect::<Vec<_>>(), 95));
                let days: Vec<f64> =
                    (0..7).map(|day| average(&y.iter().skip(day).step_by(7).copied().collect::<Vec<_>>())).collect();
                for (day, share) in shares(pattern(&a, PatternKind::Weekday)).into_iter().enumerate() {
                    off[day] += (share - (days[day] / average(&days) - 1.0)) / charts as f64;
                }
            }
            assert!(off.iter().all(|o| o.abs() < 0.03), "{noise:?} {weekend:?}: {off:.3?}");
        }
    }
}

#[test]
fn months_and_quarters_are_found_over_two_years() {
    // Busy from October to December.
    let y = dated(760, |month, _| if month >= 10 { 1.3 } else { 1.0 });
    let a = analyze(&request(Step::Day, &y, 95));
    let (months, quarters) = (pattern(&a, PatternKind::Month), pattern(&a, PatternKind::Quarter));
    assert!(months.clear && quarters.clear && months.repeats && quarters.repeats);
    assert_eq!((months.parts.len(), quarters.parts.len()), (12, 4));
    assert!(shares(months)[9..].iter().all(|s| *s > 0.12) && shares(months)[..9].iter().all(|s| *s < 0.0));
    assert!((shares(quarters)[3] - 0.21).abs() < 0.05, "{:?}", shares(quarters));
}

#[test]
fn months_seen_once_are_compared_but_are_no_pattern() {
    // June, July, and August, one after another, each higher.
    let y = dated(92, |month, _| 1.0 + 0.3 * (month - 6) as f64);
    let a = analyze(&request(Step::Day, &y, 95));
    let months = pattern(&a, PatternKind::Month);
    assert!(!months.repeats && !months.clear);
    assert_eq!(months.parts.iter().map(|p| p.part).collect::<Vec<_>>(), [6, 7, 8]);
    // Their averages as they are, with the rise still in them.
    let share = shares(months);
    assert!(share[0] < -0.18 && share[1].abs() < 0.08 && share[2] > 0.18, "{share:?}");
    assert_eq!(pattern(&a, PatternKind::Quarter).parts.len(), 2);
}

#[test]
fn only_what_the_chart_has_several_of_is_compared() {
    let kinds = |step, count| {
        let y = values(&mut Chance::new(3), Noise::Plain(0.0), step, count).into_iter().map(Some).collect::<Vec<_>>();
        analyze(&request(step, &y, 95)).patterns.iter().map(|p| p.kind).collect::<Vec<_>>()
    };
    use PatternKind::*;
    // All of it is in June.
    assert_eq!(kinds(Step::Day, 29), [Weekday, WeekOfMonth]);
    assert_eq!(kinds(Step::Hour, 40 * 24), [Weekday, Hour, WeekOfMonth, Month, Quarter]);
    assert_eq!(kinds(Step::Week, 60), [WeekOfMonth, Month, Quarter]);
    assert_eq!(kinds(Step::Month, 26), [Month, Quarter]);
    assert_eq!(kinds(Step::Month, 49), [Month, Quarter]);
}

#[test]
fn calendar_weeks_and_months_are_whole() {
    // From Monday, June 1 to Tuesday, September 8.
    let a = analyze(&request(Step::Day, &days(100), 95));
    let of = |kind| {
        a.periods.iter().filter(|p| p.kind == kind).map(|p| (p.from.as_str(), p.to.as_str())).collect::<Vec<_>>()
    };
    assert_eq!(
        of(PeriodKind::Month),
        [("2026-08-01", "2026-08-31"), ("2026-07-01", "2026-07-31"), ("2026-06-01", "2026-06-30")]
    );
    let weeks = of(PeriodKind::Week);
    assert_eq!((weeks.len(), weeks[0]), (12, ("2026-08-31", "2026-09-06")));
    assert_eq!(a.latest.unwrap().from, "2026-09-02");
}

#[test]
fn one_group_of_a_split_series_is_analyzed() {
    let config = json!({ "type": "series", "x": { "column": "region" }, "series": [{ "type": "bar", "column": "n", "splitBy": { "column": "q" } }] });
    let columns =
        json!([{ "name": "region", "type": "text" }, { "name": "n", "type": "int8" }, { "name": "q", "type": "text" }]);
    let rows = json!([["N", "1", "Q1"], ["S", "3", "Q1"], ["N", "10", null], ["S", "30", null]]);
    let first = ask(config.clone(), columns.clone(), rows.clone(), json!({}));
    assert_eq!((first.settings.unwrap().group.as_deref(), first.summary.unwrap().average), (Some("Q1"), 2.0));
    let null = ask(config.clone(), columns.clone(), rows.clone(), json!({ "choices": { "group": "null" } }));
    assert_eq!(null.summary.unwrap().average, 20.0);
    let gone = ask(config, columns, rows, json!({ "choices": { "group": "Q9" } }));
    assert_eq!(gone.problem, Some(Problem::Series));
}

#[test]
fn what_cannot_be_analyzed_says_why() {
    let rows = json!([["2026-01-01", "x"]]);
    let c = columns("at", "date");
    assert_eq!(ask(json!({ "type": "pie" }), c.clone(), rows.clone(), json!({})).problem, Some(Problem::ChartType));
    assert_eq!(ask(line("gone"), c.clone(), rows.clone(), json!({})).problem, Some(Problem::Column));
    assert_eq!(ask(line("at"), c.clone(), rows, json!({})).problem, Some(Problem::NotNumbers));
    assert_eq!(
        ask(line("at"), c.clone(), json!([["2026-01-01", "NaN"]]), json!({})).problem,
        Some(Problem::NotNumbers)
    );
    assert_eq!(ask(line("at"), c.clone(), json!([]), json!({})).problem, Some(Problem::Empty));
    assert_eq!(ask(line("at"), c, json!([["2026-01-01", null]]), json!({})).problem, Some(Problem::Empty));
}

#[test]
fn strange_requests_never_stop_it() {
    for text in [
        "",
        "{}",
        "[1",
        "{\"config\":5,\"columns\":[],\"rows\":[]}",
        "{\"config\":{\"type\":\"series\"},\"columns\":[],\"rows\":[[]]}",
    ] {
        assert!(serde_json::from_slice::<Value>(&glint_analysis::answer(text.as_bytes())).is_ok());
    }
    // Dates far apart, huge values, and tiny ones.
    let rows =
        |f: fn(i64) -> String| (0..60).map(|i| json!([dates::write(dates::DAY * i, false), f(i)])).collect::<Vec<_>>();
    for f in [
        |i: i64| format!("{}e300", i % 5 + 1),
        |i: i64| format!("{}e-300", i % 5 + 1),
        |i: i64| format!("{}", if i == 7 { 1e18 } else { 0.0 }),
    ] {
        ask(line("at"), columns("at", "date"), json!(rows(f)), json!({}));
    }
    ask(
        line("at"),
        columns("at", "date"),
        json!([["0001-01-01", "1"], ["0001-01-02", "2"], ["294276-12-31", "3"]]),
        json!({}),
    );
}
