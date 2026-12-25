//! What a metric's chart says for the dates asked for, and how other numbers
//! differ from it. Whether a difference matters is for people to say.

use serde::{Deserialize, Serialize};

use crate::dates::{self, DAY, HOUR};
use crate::request::{self, Axis, Problem, Request, number};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asked {
    #[serde(flatten)]
    pub chart: Request,
    /// Whether one value on X can be added to the next.
    #[serde(default)]
    pub adds_up: bool,
    /// How long each period is, if that was found when the metric was saved.
    /// The answer for one month is a single row, which doesn't say.
    pub length: Option<Length>,
    /// The dates asked for: from is in them, and to isn't. They're times on the
    /// data's clock. An end that's open or isn't known is left out.
    pub from: Option<String>,
    pub to: Option<String>,
    /// The time now on the same clock, such as "2026-12-23T14:05". Without it, no
    /// period counts as unfinished.
    pub now: Option<String>,
    /// Numbers to compare with the metric's.
    #[serde(default)]
    pub yours: Vec<Yours>,
    /// One to compare with all of the periods added up.
    pub your_total: Option<String>,
}

#[derive(Deserialize)]
pub struct Yours {
    /// A date in the period.
    pub at: String,
    pub value: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Length {
    Hour,
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

/// Why a chart can't be compared by period.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Obstacle {
    /// Not a bar or line chart.
    ChartType,
    /// Several series, or one that's split.
    Series,
    /// X doesn't hold dates, or something in it isn't one.
    Dates,
    /// Several values are at one date.
    Repeated,
    /// A column is missing, or a value isn't a number.
    Values,
    /// A number to compare, or its date, can't be read.
    Yours,
    /// The total was asked for, and the periods don't add up.
    NoTotal,
    /// The rows were cut off at a limit, so there's no total.
    CutOff,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub length: Option<Length>,
    /// All periods added up, if they add up.
    pub total: Option<String>,
    /// Periods that the dates asked for start or end inside of.
    pub cut: Vec<String>,
    /// The period that isn't over yet.
    pub unfinished: Option<String>,
    pub compared: Vec<Compared>,
    pub compared_total: Option<Compared>,
    /// Why nothing, or not the total, could be compared.
    pub obstacle: Option<Obstacle>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Compared {
    /// The period. Empty for the total.
    pub at: String,
    /// Nothing if the metric has no value for it.
    pub metric: Option<String>,
    pub yours: String,
    /// Yours less the metric's.
    pub difference: Option<String>,
    /// The same as a percentage of the metric's, unless that is 0.
    pub percent: Option<String>,
}

impl Length {
    /// When the period that starts at a time ends.
    fn end(self, start: i64) -> i64 {
        match self {
            Length::Hour => start + HOUR,
            Length::Day => start + DAY,
            Length::Week => start + 7 * DAY,
            Length::Month => dates::months_after(start, 1),
            Length::Quarter => dates::months_after(start, 3),
            Length::Year => dates::months_after(start, 12),
        }
    }

    /// Finds how far apart dates are, given in order and without repeats.
    fn find(times: &[i64]) -> Option<Length> {
        let same = |part: i64| times.windows(2).all(|pair| pair[0].rem_euclid(part) == pair[1].rem_euclid(part));
        let shortest = times.windows(2).map(|pair| pair[1] - pair[0]).min()?;
        if !same(HOUR) {
            return None;
        }
        if !same(DAY) {
            return Some(Length::Hour);
        }
        let dates: Vec<_> = times.iter().map(|t| dates::date(t.div_euclid(DAY))).collect();
        if shortest >= 28 * DAY && dates.iter().all(|(.., day)| *day == 1) {
            let months: Vec<i64> = dates.iter().map(|(year, month, _)| year * 12 + month - 1).collect();
            return match months.windows(2).map(|pair| pair[1] - pair[0]).min()? {
                1 => Some(Length::Month),
                3 if months.iter().all(|m| m % 3 == 0) => Some(Length::Quarter),
                12 if months.iter().all(|m| m % 12 == 0) => Some(Length::Year),
                _ => None,
            };
        }
        if same(7 * DAY) {
            return (shortest == 7 * DAY).then_some(Length::Week);
        }
        (shortest <= 3 * DAY).then_some(Length::Day)
    }
}

/// How many digits a number has after its point, as written.
fn decimals(text: &str) -> usize {
    match text.split_once('.') {
        Some((_, rest)) => rest.bytes().take_while(u8::is_ascii_digit).count(),
        None => 0,
    }
}

/// Writes a number worked out from others, whose size and digits say how many
/// of its own mean anything.
fn write(value: f64, largest: f64, decimals: usize) -> String {
    let whole = if largest >= 1.0 { largest.log10() as usize + 1 } else { 1 };
    let text = format!("{value:.*}", decimals.min(15_usize.saturating_sub(whole)));
    if text.starts_with('-') && !text.bytes().any(|b| (b'1'..=b'9').contains(&b)) { text[1..].into() } else { text }
}

fn percent(difference: f64, metric: f64) -> Option<String> {
    if metric == 0.0 {
        return None;
    }
    let percent = 100.0 * difference / metric.abs();
    // Enough digits that a small difference doesn't look like none.
    let digits = (1..6).find(|d| percent == 0.0 || percent.abs() >= 0.5 * 0.1_f64.powi(*d)).unwrap_or(6);
    Some(write(percent, percent.abs(), digits as usize))
}

fn compare(at: String, metric: Option<&str>, yours: &str) -> Option<Compared> {
    let mine = number(yours)?;
    let mut out = Compared { at, metric: None, yours: yours.into(), difference: None, percent: None };
    if let Some((text, value)) = metric.and_then(|text| Some((text, number(text)?))) {
        let largest = value.abs().max(mine.abs());
        out.metric = Some(text.into());
        out.difference = Some(write(mine - value, largest, decimals(text).max(decimals(yours))));
        out.percent = percent(mine - value, value);
    }
    Some(out)
}

fn cell(row: &[Option<String>], column: Option<usize>) -> Option<&str> {
    row.get(column?)?.as_deref()
}

pub fn facts(asked: &Asked) -> Facts {
    let mut out = Facts::default();
    out.obstacle = fill(asked, &mut out).err();
    out
}

fn fill(asked: &Asked, out: &mut Facts) -> Result<(), Obstacle> {
    let config = &asked.chart.config;
    if config["type"] != "series" {
        return Err(Obstacle::ChartType);
    }
    if config["series"].as_array().is_none_or(|all| all.len() != 1 || !all[0]["splitBy"].is_null()) {
        return Err(Obstacle::Series);
    }
    match request::read(&asked.chart) {
        Ok(series) if series.axis != Axis::Dates => return Err(Obstacle::Dates),
        // Without values, the metric has nothing for these dates, which is an answer too.
        Ok(_) | Err(Problem::Empty) => {}
        Err(_) => return Err(Obstacle::Values),
    }
    // Each period with its value as the database wrote it.
    let mut periods: Vec<(i64, Option<&str>)> = vec![];
    if !asked.chart.rows.is_empty() {
        let place = |name: &serde_json::Value| asked.chart.columns.iter().position(|c| *name == c.name);
        let (x, y) = (place(&config["x"]["column"]), place(&config["series"][0]["column"]));
        for row in &asked.chart.rows {
            let at = cell(row, x).and_then(dates::parse).ok_or(Obstacle::Dates)?;
            periods.push((at, cell(row, y)));
        }
    }
    periods.sort_by_key(|(at, _)| *at);
    if periods.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err(Obstacle::Repeated);
    }
    let times: Vec<i64> = periods.iter().map(|(at, _)| *at).collect();
    out.length = asked.length.or_else(|| Length::find(&times));
    let with_hour = out.length == Some(Length::Hour) || times.iter().any(|t| t.rem_euclid(DAY) != 0);
    let name = |time: i64| dates::write(time, with_hour);

    if let Some(length) = out.length {
        let read = |text: &Option<String>| text.as_deref().and_then(dates::parse);
        let from = read(&asked.from).unwrap_or(i64::MIN);
        let to = read(&asked.to).unwrap_or(i64::MAX);
        // If a whole period is outside the dates, they aren't about X.
        if times.iter().all(|t| *t < to && length.end(*t) > from) {
            out.cut = times.iter().filter(|t| **t < from || length.end(**t) > to).map(|t| name(*t)).collect();
        }
        let now = read(&asked.now);
        out.unfinished =
            now.and_then(|now| times.iter().find(|t| **t <= now && now < length.end(**t))).map(|t| name(*t));
    }

    let values: Vec<&str> = periods.iter().filter_map(|(_, value)| *value).collect();
    if asked.adds_up && !asked.chart.truncated && !values.is_empty() {
        let numbers: Vec<f64> = values.iter().filter_map(|text| number(text)).collect();
        let largest = numbers.iter().map(|n| n.abs()).sum();
        let digits = values.iter().map(|text| decimals(text)).max().unwrap_or(0);
        out.total = Some(write(numbers.iter().sum(), largest, digits));
    }

    let mut compared = vec![];
    for one in &asked.yours {
        let at = dates::parse(&one.at).ok_or(Obstacle::Yours)?;
        let found = periods.iter().find(|(start, _)| match out.length {
            Some(length) => *start <= at && at < length.end(*start),
            None => *start == at,
        });
        let (start, metric) = found.map_or((at, None), |(start, value)| (*start, *value));
        compared.push(compare(name(start), metric, &one.value).ok_or(Obstacle::Yours)?);
    }
    out.compared = compared;
    if let Some(yours) = &asked.your_total {
        if !asked.adds_up {
            return Err(Obstacle::NoTotal);
        }
        if asked.chart.truncated {
            return Err(Obstacle::CutOff);
        }
        out.compared_total = Some(compare(String::new(), out.total.as_deref(), yours).ok_or(Obstacle::Yours)?);
    }
    Ok(())
}
