//! What a metric's chart says for some dates, and how other numbers differ.

use glint_analysis::metric::{Asked, Facts, Length, Obstacle, facts};
use serde_json::{Value, json};

fn months(rows: Value, more: Value) -> Facts {
    let mut asked = json!({
        "config": { "type": "series", "x": { "column": "month" }, "series": [{ "type": "bar", "column": "sales" }] },
        "columns": [{ "name": "month", "type": "timestamp" }, { "name": "sales", "type": "numeric" }],
        "rows": rows, "addsUp": true, "now": "2026-12-24T10:00",
    });
    for (key, value) in more.as_object().unwrap() {
        asked[key] = value.clone();
    }
    facts(&serde_json::from_value::<Asked>(asked).unwrap())
}

fn quarter() -> Value {
    json!([["2026-01-01 00:00:00", "1204330.10"], ["2026-02-01 00:00:00", "900000.20"], ["2026-03-01 00:00:00", "0"]])
}

#[test]
fn differences_are_yours_less_the_metrics() {
    let f = months(
        quarter(),
        json!({ "yourTotal": "2104330.3", "yours": [
            { "at": "2026-01-01", "value": "1310200" },
            { "at": "2026-02-01", "value": "900000.2" },
            { "at": "2026-03-01", "value": "5" },
            { "at": "2026-04-01", "value": "7" },
        ] }),
    );
    assert_eq!(f.obstacle, None);
    assert_eq!(f.length, Some(Length::Month));
    let texts: Vec<_> = f
        .compared
        .iter()
        .map(|c| [Some(c.at.as_str()), c.metric.as_deref(), c.difference.as_deref(), c.percent.as_deref()])
        .collect();
    assert_eq!(
        texts,
        [
            [Some("2026-01-01"), Some("1204330.10"), Some("105869.90"), Some("8.8")],
            [Some("2026-02-01"), Some("900000.20"), Some("0.00"), Some("0.0")],
            // A percentage of nothing isn't a number.
            [Some("2026-03-01"), Some("0"), Some("5"), None],
            // The metric has no April.
            [Some("2026-04-01"), None, None, None],
        ]
    );
    assert_eq!(f.total.as_deref(), Some("2104330.30"));
    assert_eq!(f.compared_total.unwrap().difference.as_deref(), Some("0.00"));
}

#[test]
fn small_differences_dont_look_like_none() {
    let f = months(quarter(), json!({ "yours": [{ "at": "2026-01-01", "value": "1204330.20" }] }));
    assert_eq!(f.compared[0].difference.as_deref(), Some("0.10"));
    assert_eq!(f.compared[0].percent.as_deref(), Some("0.00001"));
    let f = months(
        json!([["2026-01-01", "-100"], ["2026-02-01", "33.333333333333333333"]]),
        json!({ "yours": [{ "at": "2026-01-01", "value": "-99.96" }, { "at": "2026-02-01", "value": "33.33" }] }),
    );
    assert_eq!((f.compared[0].difference.as_deref(), f.compared[0].percent.as_deref()), (Some("0.04"), Some("0.04")));
    assert_eq!(f.compared[1].difference.as_deref(), Some("-0.0033333333333"));
}

#[test]
fn a_period_is_found_by_any_date_in_it() {
    let f = months(quarter(), json!({ "yours": [{ "at": "2026-02-28", "value": "1" }] }));
    assert_eq!((f.compared[0].at.as_str(), f.compared[0].metric.is_some()), ("2026-02-01", true));
}

#[test]
fn says_which_periods_the_dates_cut() {
    let cut = |from: Value, to: Value| months(quarter(), json!({ "from": from, "to": to })).cut;
    let none: [&str; 0] = [];
    assert_eq!(cut(json!("2026-01-01T00:00"), json!("2026-04-01T00:00")), none);
    assert_eq!(cut(json!("2025-12-15T00:00"), json!(null)), none);
    assert_eq!(cut(json!("2026-01-15T00:00"), json!("2026-03-31T00:00")), ["2026-01-01", "2026-03-01"]);
    assert_eq!(cut(json!(null), json!("2026-03-02T09:30")), ["2026-03-01"]);
    // The dates are about another column, so they say nothing about these months.
    assert_eq!(cut(json!("2026-02-15T00:00"), json!("2026-05-01T00:00")), none);
}

#[test]
fn one_period_needs_the_length_from_before() {
    let one = json!([["2026-12-01", "10"]]);
    let f = months(one.clone(), json!({ "from": "2026-12-15T00:00" }));
    assert_eq!((f.length, f.cut.len(), f.unfinished), (None, 0, None));
    let f = months(one, json!({ "from": "2026-12-15T00:00", "length": "month" }));
    assert_eq!((f.length, f.cut.len(), f.unfinished.as_deref()), (Some(Length::Month), 1, Some("2026-12-01")));
    assert_eq!(f.total.as_deref(), Some("10"));
}

#[test]
fn finds_every_length() {
    for (dates, length) in [
        (["2026-01-01 08:00", "2026-01-01 09:00", "2026-01-02 08:00"], Some(Length::Hour)),
        (["2026-01-02", "2026-01-05", "2026-01-06"], Some(Length::Day)),
        (["2026-01-04", "2026-01-11", "2026-01-25"], Some(Length::Week)),
        (["2026-01-01", "2026-02-01", "2026-05-01"], Some(Length::Month)),
        (["2025-10-01", "2026-01-01", "2026-04-01"], Some(Length::Quarter)),
        (["2023-01-01", "2024-01-01", "2026-01-01"], Some(Length::Year)),
        (["2026-01-01", "2026-03-01", "2026-05-01"], None),
        (["2026-01-01 08:00", "2026-01-01 08:20", "2026-01-01 08:40"], None),
    ] {
        let rows: Vec<_> = dates.iter().map(|date| json!([date, "1"])).collect();
        assert_eq!(months(json!(rows), json!({})).length, length, "{dates:?}");
    }
}

#[test]
fn no_rows_is_an_answer() {
    let f = months(json!([]), json!({ "yours": [{ "at": "2026-01-01", "value": "3" }], "yourTotal": "3" }));
    assert_eq!((f.obstacle, f.total), (None, None));
    assert_eq!((f.compared[0].metric.as_deref(), f.compared_total.unwrap().difference), (None, None));
    // A month without a value has none to compare.
    let f = months(
        json!([["2026-01-01", null], ["2026-02-01", "4"]]),
        json!({ "yours": [{ "at": "2026-01-01", "value": "3" }] }),
    );
    assert_eq!((f.compared[0].metric.as_deref(), f.total.as_deref()), (None, Some("4")));
}

#[test]
fn says_what_stands_in_the_way() {
    let series = |more: Value| {
        let mut config = json!({ "type": "series", "x": { "column": "month" }, "series": [{ "column": "sales" }] });
        for (key, value) in more.as_object().unwrap() {
            config[key] = value.clone();
        }
        json!({ "config": config })
    };
    let two = json!([["2026-01-01", "1"], ["2026-01-01", "2"]]);
    for (rows, more, obstacle) in [
        (quarter(), json!({ "config": { "type": "table" } }), Obstacle::ChartType),
        (quarter(), series(json!({ "series": [{ "column": "sales" }, { "column": "sales" }] })), Obstacle::Series),
        (
            quarter(),
            series(json!({ "series": [{ "column": "sales", "splitBy": { "column": "month" } }] })),
            Obstacle::Series,
        ),
        (quarter(), series(json!({ "series": [{ "column": "gone" }] })), Obstacle::Values),
        (json!([["2026-01-01", "many"]]), json!({}), Obstacle::Values),
        (json!([["soon", "1"]]), json!({}), Obstacle::Dates),
        (json!([[null, "1"]]), json!({}), Obstacle::Dates),
        (
            quarter(),
            json!({ "columns": [{ "name": "month", "type": "text" }, { "name": "sales", "type": "int8" }] }),
            Obstacle::Dates,
        ),
        (two, json!({}), Obstacle::Repeated),
        (quarter(), json!({ "yours": [{ "at": "January", "value": "1" }] }), Obstacle::Yours),
        (quarter(), json!({ "yours": [{ "at": "2026-01-01", "value": "1,204" }] }), Obstacle::Yours),
        (quarter(), json!({ "yourTotal": "1", "addsUp": false }), Obstacle::NoTotal),
        (quarter(), json!({ "yourTotal": "1", "truncated": true }), Obstacle::CutOff),
    ] {
        let f = months(rows, more.clone());
        assert_eq!(f.obstacle, Some(obstacle), "{more}");
        assert!(f.compared_total.is_none());
    }
    // Without a total, the periods are still compared.
    let f = months(
        quarter(),
        json!({ "addsUp": false, "yourTotal": "1", "yours": [{ "at": "2026-02-01", "value": "1" }] }),
    );
    assert_eq!((f.compared.len(), f.total), (1, None));
}
