//! What Glint asks: a chart's config and data, and the choices for the analysis.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// The chart's config, as saved.
    pub config: Value,
    /// Types are the database's own, such as "int8" in Postgres or "int64" in BigQuery.
    pub columns: Vec<Column>,
    /// Values as the database prints them.
    pub rows: Vec<Vec<Option<String>>>,
    /// Whether the rows were cut off at a limit.
    #[serde(default)]
    pub truncated: bool,
    /// The time now on the clock of the data's time zone, such as
    /// "2026-12-23T14:05". Without it, no date counts as unfinished.
    pub now: Option<String>,
    /// Whatever isn't chosen comes from the config, then from the defaults.
    #[serde(default)]
    pub choices: Choices,
}

#[derive(Deserialize)]
pub struct Column {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub series: Option<usize>,
    pub group: Option<String>,
    pub confidence: Option<u32>,
    pub missing_dates: Option<MissingDates>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MissingDates {
    Skip,
    Zero,
}

/// The choices an analysis was made with.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// An index into the config's series.
    pub series: usize,
    /// For a split series, the value it's for. NULL is "null", as in configs.
    pub group: Option<String>,
    pub confidence: u32,
    pub missing_dates: MissingDates,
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

/// One series of a chart: its values, and where they are along X.
pub struct Points {
    pub settings: Settings,
    /// Whether X holds dates.
    pub dated: bool,
    pub x: Vec<Option<String>>,
    pub y: Vec<Option<f64>>,
}

/// Types that hold dates, by Postgres's names and BigQuery's.
const TIMES: [&str; 4] = ["date", "timestamp", "timestamptz", "datetime"];

/// Reads a number as the database prints it. NaN and Infinity aren't numbers here.
pub fn number(text: &str) -> Option<f64> {
    let first = text.trim_start_matches(['+', '-']).as_bytes().first()?;
    if !first.is_ascii_digit() && *first != b'.' {
        return None;
    }
    text.parse::<f64>().ok().filter(|n| n.is_finite())
}

/// Finds the chosen series' values in the data.
pub fn read(request: &Request) -> Result<Points, Problem> {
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
    let saved = &config["analysis"];
    let choices = &request.choices;
    let series = choices.series.or(saved["series"].as_u64().map(|n| n as usize)).unwrap_or(0);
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
        missing_dates: choices.missing_dates.unwrap_or(match saved["missingDates"].as_str() {
            Some("zero") => MissingDates::Zero,
            _ => MissingDates::Skip,
        }),
    };

    let rows: Vec<_> =
        request.rows.iter().filter(|row| split.is_none_or(|column| Some(name(row, column)) == group)).collect();
    if rows.is_empty() {
        return Err(if request.rows.is_empty() { Problem::Empty } else { Problem::Series });
    }
    let mut values = Vec::with_capacity(rows.len());
    for row in &rows {
        values.push(match cell(row, y) {
            None => None,
            Some(text) => Some(number(&text).ok_or(Problem::NotNumbers)?),
        });
    }
    if values.iter().all(Option::is_none) {
        return Err(Problem::Empty);
    }
    let kind = config["x"]["type"].as_str().unwrap_or("auto");
    Ok(Points {
        settings,
        dated: kind == "time" || (kind != "number" && TIMES.contains(&request.columns[x].kind.as_str())),
        x: rows.iter().map(|row| cell(row, x)).collect(),
        y: values,
    })
}
