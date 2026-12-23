//! Puts a series' values on a timeline of even steps, and leaves out what can't
//! be compared, such as a day that isn't over.

use serde::Serialize;

use crate::dates::{self, DAY, HOUR};
use crate::request::{MissingDates, Points};

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Step {
    Hour,
    Day,
    Week,
    Month,
}

/// Something to know about what an analysis used and left out.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "code")]
pub enum Note {
    /// It isn't over yet, so it was left out.
    Unfinished { at: String },
    /// The first week or month, which the query's dates may have cut short, was left out.
    FirstPeriod { at: String },
    /// Dates without a row were left out.
    MissingSkipped { count: usize, of: usize },
    /// Dates without a row were counted as zero.
    MissingZero { count: usize, of: usize },
    /// Rows without a value were left out.
    Nulls { count: usize },
    /// A day of the week that never has a row. 1 is Monday.
    Closed { weekday: i64 },
    /// The rows were cut off at a limit.
    CutOff,
    /// Only the latest values were used, since there are so many.
    Latest { count: usize },
    /// Values are small counts, so no single one can stand out.
    SmallCounts,
    /// With under a year of data, a yearly peak looks the same as a trend.
    UnderAYear,
}

/// Why dates couldn't be compared, so there's only a summary.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "code")]
pub enum Limit {
    /// X doesn't hold dates.
    NoDates,
    /// Something in X isn't a date.
    UnreadableDate,
    /// Several values are at one date.
    Repeated { at: String },
    /// Dates aren't hourly, daily, weekly, or monthly.
    Spacing,
    /// Rows are missing because the result was cut off.
    CutOff,
    /// More than half of the dates have no row.
    Sparse { count: usize, of: usize },
    /// There's too little history. Counted in days, weeks, or months.
    History { have: i64, need: i64 },
    /// All values are the same.
    Constant,
    /// Values wander, with no level that they return to.
    Wanders,
}

/// A value at a place on the timeline.
#[derive(Clone, Debug)]
pub struct Spot {
    /// Steps since the first one.
    pub slot: i64,
    /// Milliseconds since 1970, on the data's clock.
    pub time: i64,
    pub value: f64,
    /// Whether it stands for a missing row.
    pub filled: bool,
}

pub struct Timeline {
    pub step: Step,
    pub spots: Vec<Spot>,
    pub notes: Vec<Note>,
}

/// Beyond this many values, a chart's shape has long changed, and only the latest say what's normal.
const MOST: usize = 2_000;

impl Step {
    fn index(self, time: i64) -> i64 {
        match self {
            Step::Hour => time.div_euclid(HOUR),
            Step::Day => time.div_euclid(DAY),
            Step::Week => time.div_euclid(7 * DAY),
            Step::Month => {
                let (year, month, _) = dates::date(time.div_euclid(DAY));
                year * 12 + month - 1
            }
        }
    }

    /// The time some steps after another.
    pub fn after(self, time: i64, steps: i64) -> i64 {
        match self {
            Step::Hour => time + steps * HOUR,
            Step::Day => time + steps * DAY,
            Step::Week => time + steps * 7 * DAY,
            Step::Month => {
                let (year, month, day) = dates::date(time.div_euclid(DAY));
                let months = year * 12 + month - 1 + steps;
                dates::days(months.div_euclid(12), months.rem_euclid(12) + 1, day) * DAY + time.rem_euclid(DAY)
            }
        }
    }

    pub fn write(self, time: i64) -> String {
        dates::write(time, self == Step::Hour)
    }

    /// Finds the step between dates, given in order and without repeats.
    fn find(times: &[i64]) -> Option<Step> {
        let same = |part: fn(i64) -> i64| times.windows(2).all(|pair| part(pair[0]) == part(pair[1]));
        if times.len() < 2 || !same(|t| t.rem_euclid(HOUR)) {
            return None;
        }
        if !same(|t| t.rem_euclid(DAY)) {
            return Some(Step::Hour);
        }
        let first_of_month = times.iter().all(|t| dates::date(t.div_euclid(DAY)).2 == 1);
        let shortest = times.windows(2).map(|pair| pair[1] - pair[0]).min().unwrap_or(0);
        if first_of_month && shortest >= 28 * DAY {
            let months: Vec<i64> = times.iter().map(|t| Step::Month.index(*t)).collect();
            // Quarters and years are too long to compare.
            return (months.windows(2).map(|pair| pair[1] - pair[0]).min() == Some(1)).then_some(Step::Month);
        }
        if same(|t| t.rem_euclid(7 * DAY)) {
            return (shortest == 7 * DAY).then_some(Step::Week);
        }
        (shortest <= 3 * DAY).then_some(Step::Day)
    }
}

/// Lines the values up by date. Returns why it can't, if it can't.
pub fn arrange(points: &Points, now: Option<&str>) -> Result<Timeline, Limit> {
    let mut dated: Vec<(i64, &str, Option<f64>)> = vec![];
    for (x, y) in points.x.iter().zip(&points.y) {
        // The chart itself warns about rows without a date.
        if let Some(text) = x {
            dated.push((dates::parse(text).ok_or(Limit::UnreadableDate)?, text, *y));
        }
    }
    dated.sort_by_key(|(time, ..)| *time);
    // When clocks go back, an hour comes twice, told apart only by its offset. The first stays.
    let mut repeated = None;
    dated.dedup_by(|next, kept| {
        if next.0 == kept.0 && next.1 == kept.1 {
            repeated = Some(next.0);
        }
        next.0 == kept.0
    });
    if let Some(time) = repeated {
        return Err(Limit::Repeated { at: dates::write(time, time.rem_euclid(DAY) != 0) });
    }
    let times: Vec<i64> = dated.iter().map(|(time, ..)| *time).collect();
    let step = Step::find(&times).ok_or(Limit::Spacing)?;

    let mut notes = vec![];
    if let Some(now) = now.and_then(dates::parse) {
        let over = dated.iter().take_while(|(time, ..)| step.after(*time, 1) <= now).count();
        if let Some((time, ..)) = dated.get(over) {
            notes.push(Note::Unfinished { at: step.write(*time) });
        }
        dated.truncate(over);
    }
    if matches!(step, Step::Week | Step::Month) && dated.len() > 1 {
        let (time, ..) = dated.remove(0);
        notes.push(Note::FirstPeriod { at: step.write(time) });
    }
    if dated.is_empty() {
        return Err(Limit::History { have: 0, need: 1 });
    }
    if dated.len() > MOST {
        dated.drain(..dated.len() - MOST);
        notes.push(Note::Latest { count: MOST });
    }

    let first = dated[0].0;
    let start = step.index(first);
    let nulls = dated.iter().filter(|(.., value)| value.is_none()).count();
    let mut spots: Vec<Spot> = vec![];
    let mut next = 0;
    let mut missing = 0;
    let mut missing_by_weekday = [0; 7];
    let mut seen_by_weekday = [0; 7];
    for &(time, _, value) in &dated {
        let slot = step.index(time) - start;
        // A long gap among few values is refused below, so this can't run away.
        for empty in next..slot.min(next + 100_000) {
            missing += 1;
            let time = step.after(first, empty);
            missing_by_weekday[(dates::weekday(time.div_euclid(DAY)) - 1) as usize] += 1;
            if points.settings.missing_dates == MissingDates::Zero {
                spots.push(Spot { slot: empty, time, value: 0.0, filled: true });
            }
        }
        seen_by_weekday[(dates::weekday(time.div_euclid(DAY)) - 1) as usize] += 1;
        if let Some(value) = value {
            spots.push(Spot { slot, time, value, filled: false });
        }
        next = slot + 1;
    }
    let of = next as usize;
    if nulls > 0 {
        notes.push(Note::Nulls { count: nulls });
    }
    if missing > 0 {
        if points.settings.missing_dates == MissingDates::Zero {
            notes.push(Note::MissingZero { count: missing, of });
        } else {
            if missing * 2 > of {
                return Err(Limit::Sparse { count: missing, of });
            }
            notes.push(Note::MissingSkipped { count: missing, of });
        }
    }
    if step == Step::Day {
        for day in 0..7 {
            if seen_by_weekday[day] == 0 && missing_by_weekday[day] >= 3 {
                notes.push(Note::Closed { weekday: day as i64 + 1 });
            }
        }
    }
    Ok(Timeline { step, spots, notes })
}
