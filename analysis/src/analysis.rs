//! Works out the numbers behind a chart: its average, median, and percentiles,
//! a straight line through its values, and the range around that line that most
//! of them fall in.
//!
//! It draws no conclusions. What the numbers mean is for people to say.

use serde::Serialize;

use crate::request::{self, Axis, Point, Problem, Request, Settings};
use crate::stats::{self, Line};

/// Everything worked out from one series of a chart.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    /// Why there's nothing at all, if there isn't.
    pub problem: Option<Problem>,
    pub settings: Option<Settings>,
    pub axis: Option<Axis>,
    pub notes: Vec<Note>,
    pub summary: Option<Summary>,
    /// The straight line closest to the values. None with fewer than two, or
    /// when X holds names, which have no order to follow.
    pub trend: Option<Trend>,
    /// None with fewer than three values.
    pub range: Option<Range>,
    /// Every value that was used, in order.
    pub values: Vec<Placed>,
}

/// What an analysis left out, or may be missing.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "code")]
pub enum Note {
    /// Rows without a value aren't values, so they don't count.
    Nulls { count: usize },
    /// The last value was left out, as asked. This is where it is on X.
    LastLeftOut { at: Option<String> },
    /// The rows were cut off at a limit, so this is only about those there are.
    CutOff,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub count: usize,
    pub average: f64,
    pub median: f64,
    /// Those asked for, from the lowest.
    pub percentiles: Vec<Percentile>,
    pub lowest: Extreme,
    pub highest: Extreme,
    /// The sample standard deviation. None for a single value.
    pub deviation: Option<f64>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Percentile {
    /// Such as 25, for the value that 25% are at or below.
    pub percent: f64,
    pub value: f64,
}

#[derive(Debug, Serialize)]
pub struct Extreme {
    pub value: f64,
    /// Where it is on X, as the database printed it. None for null.
    pub at: Option<String>,
}

/// What a slope is for.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Per {
    Hour,
    Day,
    /// 1 on an X of numbers.
    One,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trend {
    /// The line at the first value, and at the last.
    pub start: f64,
    pub end: f64,
    /// How far the end is from the start, such as 0.04 for 4%. None if any value
    /// or the line is negative, which would mislead.
    pub share: Option<f64>,
    pub per: Per,
    pub slope: f64,
    /// How much of the values' ups and downs the line accounts for, from 0 to 1.
    /// None when every value is the same, since there are none.
    pub r_squared: Option<f64>,
    /// What R² is on average for this many values with no trend at all.
    pub r_squared_by_chance: f64,
}

/// How wide the range is, and how many values are in it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    /// How far it reaches either way, in the middle of the chart. It's a little wider toward the ends.
    pub width: f64,
    /// The same as a share of the average. None if any value is negative, or the average is 0.
    pub share: Option<f64>,
    /// How many values are inside.
    pub inside: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Inside,
    Above,
    Below,
}

/// A value, with the line and the range where it is.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Placed {
    /// As the database printed it. None for null.
    pub at: Option<String>,
    pub value: f64,
    pub trend: Option<f64>,
    pub low: Option<f64>,
    pub high: Option<f64>,
    pub place: Option<Place>,
}

/// Slopes are for an hour on charts of dates shorter than this many days, unless
/// every value is for the same time of day.
const SHORT: f64 = 3.0;
/// A range takes three values, since any two are exactly on their line.
const RANGE_NEEDS: usize = 3;

pub fn analyze(request: &Request) -> Analysis {
    let mut read = match request::read(request) {
        Ok(read) => read,
        Err(problem) => return Analysis { problem: Some(problem), ..Default::default() },
    };
    let mut notes = vec![];
    if request.truncated {
        notes.push(Note::CutOff);
    }
    if read.nulls > 0 {
        notes.push(Note::Nulls { count: read.nulls });
    }
    if read.settings.leave_out_last
        && read.points.len() > 1
        && let Some(last) = read.points.pop()
    {
        notes.push(Note::LastLeftOut { at: last.at });
    }

    let points = read.points;
    let y: Vec<f64> = points.iter().map(|p| p.y).collect();
    let summary = summarize(&points, &y, &read.settings.percentiles);
    let average = summary.average;
    let negative = y.iter().any(|v| *v < 0.0);

    let x: Vec<f64> = points.iter().map(|p| p.x).collect();
    let line = if read.axis == Axis::Names { None } else { stats::line(&x, &y) };
    let level = Line::level(&y);
    let trend = line.as_ref().map(|line| describe(line, &x, &y, read.axis, negative));

    let around = line.as_ref().unwrap_or(&level);
    let chance = 1.0 - f64::from(read.settings.confidence) / 100.0;
    let reach = (y.len() >= RANGE_NEEDS).then(|| stats::t_limit(chance, around.df) * around.spread);
    // Values on a perfectly straight line aren't outside it because of a rounding error.
    let rounding = 1e-9 * y.iter().fold(0.0, |most: f64, v| most.max(v.abs()));

    let values: Vec<Placed> = points
        .into_iter()
        .map(|Point { at, x, y: value }| {
            let middle = around.at(x);
            let ends = reach.map(|reach| {
                let reach = reach * around.uncertainty(x);
                // Where nothing is negative, a negative value can't be expected either.
                let low = if negative { middle - reach } else { (middle - reach).max(0.0) };
                (low, middle + reach)
            });
            Placed {
                at,
                value,
                trend: line.as_ref().map(|line| line.at(x)),
                low: ends.map(|(low, _)| low),
                high: ends.map(|(_, high)| high),
                place: ends.map(|(low, high)| {
                    if value > high + rounding {
                        Place::Above
                    } else if value < low - rounding {
                        Place::Below
                    } else {
                        Place::Inside
                    }
                }),
            }
        })
        .collect();
    let range = reach.map(|reach| {
        let width = reach * around.uncertainty(around.middle);
        Range {
            width,
            share: (!negative && average > 0.0).then(|| width / average),
            inside: values.iter().filter(|v| v.place == Some(Place::Inside)).count(),
        }
    });

    Analysis {
        problem: None,
        settings: Some(read.settings),
        axis: Some(read.axis),
        notes,
        summary: Some(summary),
        trend,
        range,
        values,
    }
}

fn summarize(points: &[Point], y: &[f64], percentiles: &[f64]) -> Summary {
    let extreme = |better: fn(f64, f64) -> bool| {
        let mut best = 0;
        for i in 1..y.len() {
            if better(y[i], y[best]) {
                best = i;
            }
        }
        Extreme { value: y[best], at: points[best].at.clone() }
    };
    let average = stats::average(y);
    let mut sorted = y.to_vec();
    sorted.sort_by(f64::total_cmp);
    Summary {
        count: y.len(),
        average,
        median: stats::quantile(&sorted, 0.5),
        percentiles: percentiles
            .iter()
            .map(|&percent| Percentile { percent, value: stats::quantile(&sorted, percent / 100.0) })
            .collect(),
        lowest: extreme(|a, b| a < b),
        highest: extreme(|a, b| a > b),
        deviation: (y.len() > 1)
            .then(|| (y.iter().map(|v| (v - average).powi(2)).sum::<f64>() / (y.len() - 1) as f64).sqrt()),
    }
}

fn describe(line: &Line, x: &[f64], y: &[f64], axis: Axis, negative: bool) -> Trend {
    let (first, last) = (x[0], x[x.len() - 1]);
    let (start, end) = (line.at(first), line.at(last));
    let hourly = || x.iter().any(|at| (at.fract() - first.fract()).abs() > 1e-6);
    let (per, slope) = match axis {
        Axis::Dates if last - first < SHORT && hourly() => (Per::Hour, line.slope / 24.0),
        Axis::Dates => (Per::Day, line.slope),
        _ => (Per::One, line.slope),
    };
    Trend {
        start,
        end,
        share: (!negative && start > 0.0 && end >= 0.0).then(|| end / start - 1.0),
        per,
        slope,
        r_squared: line.r_squared,
        // The average of R² when values have nothing to do with X.
        r_squared_by_chance: 1.0 / (y.len() - 1) as f64,
    }
}
