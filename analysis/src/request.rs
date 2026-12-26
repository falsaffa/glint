//! What Glint asks: a chart's config and data, and the choices for the analysis.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::dates;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// The chart's config, as saved.
    pub config: Value,
    pub columns: Vec<Column>,
    /// Values as the database prints them.
    pub rows: Vec<Vec<Option<String>>>,
    /// Whether the rows were cut off at a limit.
    #[serde(default)]
    pub truncated: bool,
    /// Whatever isn't chosen comes from the config, then from the defaults.
    #[serde(default)]
    pub choices: Choices,
}

#[derive(Deserialize)]
pub struct Column {
    pub name: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub series: Option<usize>,
    pub group: Option<String>,
    pub confidence: Option<u32>,
    pub percentiles: Option<Vec<f64>>,
    pub leave_out_last: Option<bool>,
}

/// The choices an analysis was made with.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// An index into the config's series.
    pub series: usize,
    /// For a split series, the value it's for. NULL is "null", as in configs.
    pub group: Option<String>,
    /// How many of 100 values the range should hold.
    pub confidence: u32,
    /// In order, without repeats.
    pub percentiles: Vec<f64>,
    pub leave_out_last: bool,
}

/// Why there's nothing to analyze at all.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    /// Not a bar or line chart.
    ChartType,
    /// A column that the config names isn't in the data, or is there twice.
    Column,
    /// The series, or its group, isn't there.
    Series,
    /// A value isn't a number.
    NotNumbers,
    /// There are no values.
    Empty,
}

/// What X holds.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Axis {
    Dates,
    Numbers,
    /// Anything else, such as regions, which have no order to follow.
    Names,
}

/// One series of a chart.
pub struct Series {
    pub settings: Settings,
    pub axis: Axis,
    /// From the first to the last on X. Names keep the order of the rows.
    pub points: Vec<Point>,
    /// How many rows have no value.
    pub nulls: usize,
}

#[derive(Debug)]
pub struct Point {
    /// Where it is on X, as the database printed it.
    pub at: Option<String>,
    /// The same as a number: a date in days since 1970. For names, it says nothing.
    pub x: f64,
    pub y: f64,
}

/// The most percentiles at once. The chart config has the same limit.
const MOST_PERCENTILES: usize = 10;

/// Reads a number as the database prints it. NaN and Infinity aren't numbers here.
pub fn number(text: &str) -> Option<f64> {
    let first = text.trim_start_matches(['+', '-']).as_bytes().first()?;
    if !first.is_ascii_digit() && *first != b'.' {
        return None;
    }
    text.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// Finds the chosen series' values in the data.
pub fn read(request: &Request) -> Result<Series, Problem> {
    let config = &request.config;
    if config["type"] != "series" {
        return Err(Problem::ChartType);
    }
    let find = |name: &Value| -> Result<usize, Problem> {
        let name = name.as_str().ok_or(Problem::Column)?;
        let mut places = request.columns.iter().enumerate().filter(|(_, c)| c.name == name).map(|(i, _)| i);
        match (places.next(), places.next()) {
            (Some(i), None) => Ok(i),
            _ => Err(Problem::Column),
        }
    };
    let analysis = &config["analysis"];
    let choices = &request.choices;
    let series = choices.series.or(analysis["series"].as_u64().map(|n| n as usize)).unwrap_or(0);
    let saved = saved_for(analysis, series, choices.group.as_deref());
    let item = config["series"].get(series).ok_or(Problem::Series)?;
    let x = find(&config["x"]["column"])?;
    let y = find(&item["column"])?;
    let split = match &item["splitBy"] {
        Value::Null => None,
        by => Some(find(&by["column"])?),
    };
    let cell = |row: &Vec<Option<String>>, column: usize| row.get(column).cloned().flatten();
    let name = |row: &Vec<Option<String>>, column: usize| cell(row, column).unwrap_or_else(|| "null".into());
    let group = split.and_then(|column| {
        // A saved group is for the saved series, not for another one just chosen.
        let saved_group = if choices.series.is_none_or(|s| saved["series"].as_u64() == Some(s as u64)) {
            saved["group"].as_str().map(String::from)
        } else {
            None
        };
        choices.group.clone().or(saved_group).or_else(|| request.rows.first().map(|row| name(row, column)))
    });
    let settings = Settings {
        series,
        group: group.clone(),
        confidence: match choices.confidence.or(saved["confidence"].as_u64().map(|n| n as u32)) {
            Some(90) => 90,
            Some(99) => 99,
            _ => 95,
        },
        percentiles: tidy(choices.percentiles.clone().unwrap_or_else(|| {
            saved["percentiles"].as_array().map_or(vec![], |all| all.iter().filter_map(Value::as_f64).collect())
        })),
        // This one is for the whole chart.
        leave_out_last: choices.leave_out_last.or(analysis["leaveOutLast"].as_bool()).unwrap_or(false),
    };

    let rows: Vec<_> =
        request.rows.iter().filter(|row| split.is_none_or(|column| Some(name(row, column)) == group)).collect();
    if rows.is_empty() {
        return Err(if request.rows.is_empty() { Problem::Empty } else { Problem::Series });
    }
    let axis = axis_of(rows.iter().filter_map(|row| row.get(x).and_then(Option::as_deref)));
    let mut nulls = 0;
    let mut points = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(text) = cell(row, y) else {
            nulls += 1;
            continue;
        };
        let y = number(&text).ok_or(Problem::NotNumbers)?;
        let at = cell(row, x);
        let place = match axis {
            Axis::Names => Some(0.0),
            // Without a place on X, it isn't on the chart, which warns about it.
            _ => at.as_deref().and_then(|text| place(axis, text)),
        };
        if let Some(x) = place {
            points.push(Point { at, x, y });
        }
    }
    if points.is_empty() {
        return Err(Problem::Empty);
    }
    points.sort_by(|a, b| a.x.total_cmp(&b.x));
    Ok(Series { settings, axis, points, nulls })
}

/// What the config has for a series: its first set of choices, or one of the
/// others. A series without its own has what the first says.
fn saved_for<'a>(analysis: &'a Value, series: usize, group: Option<&str>) -> &'a Value {
    let all = || std::iter::once(analysis).chain(analysis["others"].as_array().into_iter().flatten());
    let same = |saved: &&Value| saved["series"].as_u64() == Some(series as u64);
    all()
        .filter(same)
        .find(|saved| group.is_none_or(|group| saved["group"].as_str() == Some(group)))
        .or_else(|| all().find(same))
        .unwrap_or(analysis)
}

/// What X holds: dates or numbers if all of it is, whatever the column's type.
fn axis_of<'a>(texts: impl Iterator<Item = &'a str> + Clone) -> Axis {
    for axis in [Axis::Dates, Axis::Numbers] {
        let mut some = false;
        if texts.clone().all(|text| {
            some = true;
            place(axis, text).is_some()
        }) && some
        {
            return axis;
        }
    }
    Axis::Names
}

fn place(axis: Axis, text: &str) -> Option<f64> {
    match axis {
        Axis::Dates => dates::parse(text).map(|time| time as f64 / dates::DAY as f64),
        Axis::Numbers => number(text),
        Axis::Names => None,
    }
}

/// Leaves out what isn't a percentile, and repeats.
fn tidy(mut percentiles: Vec<f64>) -> Vec<f64> {
    percentiles.retain(|p| (0.1..=99.9).contains(p));
    percentiles.sort_by(f64::total_cmp);
    percentiles.dedup();
    percentiles.truncate(MOST_PERCENTILES);
    percentiles
}
