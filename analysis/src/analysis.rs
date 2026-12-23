//! Works out what a chart's values say: what's typical, what's expected at each
//! date, whether there's a trend, and what's different.
//!
//! It gives no opinion. Whether a change is good or bad is for people to say.

use serde::Serialize;

use crate::dates::{self, DAY};
use crate::request::{self, Points, Problem, Request, Settings};
use crate::stats::{self, Fit, Row, dot};
use crate::timeline::{self, Limit, Note, Spot, Step};

/// Everything worked out from a chart. Dates are written as "2026-12-01", or
/// "2026-12-01T14:00" for hourly values.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    /// Why there's nothing at all, if there isn't.
    pub problem: Option<Problem>,
    pub settings: Option<Settings>,
    pub step: Option<Step>,
    pub summary: Option<Summary>,
    /// Why there's only a summary, if so.
    pub limit: Option<Limit>,
    pub notes: Vec<Note>,
    pub trend: Option<Trend>,
    pub change: Option<Change>,
    /// Every way to compare dates that the chart has at least two parts of, clear or not.
    pub patterns: Vec<Pattern>,
    /// Every value that was used, in order.
    pub values: Vec<Judged>,
    /// How many values fall outside their range by chance.
    pub outside_by_chance: Option<f64>,
    /// The latest 7 days, or the latest week or month if there's one value for each.
    pub latest: Option<Period>,
    /// The latest calendar weeks and months, newest first.
    pub periods: Vec<Period>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub count: usize,
    pub average: f64,
    pub median: f64,
    pub lowest: Extreme,
    pub highest: Extreme,
    /// Half of the values are between these.
    pub middle_low: f64,
    pub middle_high: f64,
    /// Whether a few large or small values pull the average away from the median.
    pub pulled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extreme {
    pub value: f64,
    /// A date, or whatever X holds.
    pub at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Increasing,
    Decreasing,
    /// Any slope that fits is small.
    Steady,
    /// It can't be told: a larger slope could fit too.
    Unclear,
}

/// A rate or difference: the best estimate, and the range it could be in.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Range {
    pub value: f64,
    pub low: f64,
    pub high: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Per {
    Week,
    Month,
    Year,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trend {
    pub direction: Direction,
    /// What the rates are for.
    pub per: Per,
    /// How much values change by, as an amount.
    pub amount: Range,
    /// The same as a share, such as 0.04 for 4%. Not for values that can be negative.
    pub share: Option<Range>,
    /// The share over the whole chart.
    pub overall: Option<Range>,
    /// How often chance alone looks like at least this much of a trend.
    pub chance: f64,
}

/// A lasting move to another level.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// The first date at the new level, or close to it.
    pub at: String,
    pub before: f64,
    pub after: f64,
    pub share: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PatternKind {
    /// Parts 1 to 7 are Monday to Sunday.
    Weekday,
    /// Parts 0 to 23 are hours.
    Hour,
    /// Part 1 is days 1 to 7 of a month, 2 is days 8 to 14, and so on. Part 5 is the 29th to the end.
    WeekOfMonth,
    /// Parts 1 to 12 are January to December.
    Month,
    /// Parts 1 to 4 begin with January, April, July, and October.
    Quarter,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pattern {
    pub kind: PatternKind,
    /// Whether the chart is long enough to tell a pattern from something that happened once.
    pub repeats: bool,
    /// Whether chance hardly explains the differences.
    pub clear: bool,
    pub parts: Vec<Part>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub part: i64,
    /// How far its average is from the average of all the parts, as an amount.
    pub amount: f64,
    pub share: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Inside,
    Above,
    Below,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Judged {
    pub at: String,
    pub value: f64,
    /// Whether it stands for a date without a row.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub filled: bool,
    pub expected: f64,
    /// The trend at this date, without patterns.
    pub trend: f64,
    /// The expected range. None when single values can't be judged.
    pub low: Option<f64>,
    pub high: Option<f64>,
    pub place: Option<Place>,
    /// So far outside the range that chance hardly explains it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub far: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PeriodKind {
    Latest,
    Week,
    Month,
}

/// A stretch of time, compared with what the rest of the chart leads to expect.
/// Every amount is an average for each hour, day, week, or month in it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Period {
    pub kind: PeriodKind,
    /// The dates of its first and last values.
    pub from: String,
    pub to: String,
    pub count: usize,
    /// How many values it would have with none missing.
    pub of: usize,
    pub average: f64,
    pub expected: f64,
    pub low: f64,
    pub high: f64,
    pub place: Place,
    /// How often chance alone would put it at least this far from what's expected.
    pub chance: f64,
}

/// Patterns must be this unlikely by chance, since there are several to try.
const PATTERN_CHANCE: f64 = 0.01;
/// The chance that one chart has any value far outside its range.
const FAR_CHANCE: f64 = 0.03;
/// A lasting change is at least this many times its own uncertainty.
const CHANGE_LIMIT: f64 = 4.0;
/// And at least this many times without the latest period.
const CHANGE_CONFIRMED: f64 = 3.0;
/// How much better a lasting change must explain the values than a trend does.
const CHANGE_MARGIN: f64 = 3.5;
/// Too close to either end, a lasting change can't be told from a passing one.
const CHANGE_FROM_END: usize = 14;
/// From here on, a value says more about the one before it than about any level.
const WANDERS: f64 = 0.9;
/// A slope that could move values by no more than this over the chart is steady.
const STEADY: f64 = 0.10;
/// Calendar periods to judge, of each kind.
const MOST_PERIODS: usize = 12;

pub fn analyze(request: &Request) -> Analysis {
    let points = match request::read(request) {
        Ok(points) => points,
        Err(problem) => {
            return Analysis { problem: Some(problem), ..Default::default() };
        }
    };
    let mut analysis = Analysis { settings: Some(points.settings.clone()), ..Default::default() };
    if request.truncated {
        analysis.notes.push(Note::CutOff);
    }
    if !points.dated {
        analysis.limit = Some(Limit::NoDates);
        analysis.summary = Some(summarize_rows(&points));
        return analysis;
    }
    let arranged = timeline::arrange(&points, request.now.as_deref());
    let line = match arranged {
        Ok(line) if !line.spots.is_empty() => line,
        Ok(_) => {
            analysis.limit = Some(Limit::History { have: 0, need: 1 });
            return analysis;
        }
        Err(limit) => {
            analysis.limit = Some(limit);
            analysis.summary = Some(summarize_rows(&points));
            return analysis;
        }
    };
    analysis.step = Some(line.step);
    analysis.notes.extend(line.notes);
    let values: Vec<f64> = line.spots.iter().map(|s| s.value).collect();
    let places: Vec<Option<String>> = line.spots.iter().map(|s| Some(line.step.write(s.time))).collect();
    analysis.summary = Some(summarize(&values, &places));
    if request.truncated {
        // The missing rows could change anything else.
        analysis.limit = Some(Limit::CutOff);
        return analysis;
    }
    compare(&mut analysis, line.step, &line.spots, points.settings.confidence);
    analysis
}

fn summarize_rows(points: &Points) -> Summary {
    let (values, places): (Vec<f64>, Vec<Option<String>>) =
        points.y.iter().zip(&points.x).filter_map(|(y, x)| y.map(|y| (y, x.clone()))).unzip();
    summarize(&values, &places)
}

fn summarize(values: &[f64], places: &[Option<String>]) -> Summary {
    let extreme = |better: fn(f64, f64) -> bool| {
        let mut best = 0;
        for i in 1..values.len() {
            if better(values[i], values[best]) {
                best = i;
            }
        }
        Extreme { value: values[best], at: places[best].clone() }
    };
    let average = values.iter().sum::<f64>() / values.len() as f64;
    let median = stats::median(values);
    Summary {
        count: values.len(),
        average,
        median,
        lowest: extreme(|a, b| a < b),
        highest: extreme(|a, b| a > b),
        middle_low: stats::quantile(values, 0.25),
        middle_high: stats::quantile(values, 0.75),
        pulled: (average - median).abs() > 0.1 * median.abs(),
    }
}

/// How many steps the latest period has.
fn latest(step: Step) -> i64 {
    match step {
        Step::Hour => 7 * 24,
        Step::Day => 7,
        Step::Week | Step::Month => 1,
    }
}

/// How many steps a year has.
fn year(step: Step) -> i64 {
    match step {
        Step::Hour => 365 * 24,
        Step::Day => 365,
        Step::Week => 52,
        Step::Month => 12,
    }
}

/// The ways to compare dates that may repeat, as far as the values allow.
fn ways_to_compare(step: Step) -> &'static [PatternKind] {
    use PatternKind::{Hour, Month, Quarter, WeekOfMonth, Weekday};
    match step {
        Step::Hour => &[Weekday, Hour, WeekOfMonth, Month, Quarter],
        Step::Day => &[Weekday, WeekOfMonth, Month, Quarter],
        Step::Week => &[WeekOfMonth, Month, Quarter],
        Step::Month => &[Month, Quarter],
    }
}

/// Whether the chart covers something often enough to call it a pattern: two
/// years for months and quarters, and three months for the weeks of a month.
fn repeats(kind: PatternKind, step: Step, spots: &[Spot]) -> bool {
    let (first, last) = (&spots[0], &spots[spots.len() - 1]);
    match kind {
        // Any chart with enough history has several weeks.
        PatternKind::Weekday | PatternKind::Hour => true,
        // The shortest three months, February to April, have 89 days.
        PatternKind::WeekOfMonth => (last.time - first.time).div_euclid(DAY) >= 88,
        PatternKind::Month | PatternKind::Quarter => last.slot - first.slot + 1 >= 2 * year(step),
    }
}

/// Whether values may have no level that they return to. The fewer there are,
/// the less sure the carry-over is, so the lower it has to be.
fn wanders(fit: &Fit, count: usize) -> bool {
    fit.carry + ((1.0 - fit.carry * fit.carry) / count as f64).sqrt() >= WANDERS
}

/// How much history a trend and an expected range need, in steps.
fn history(step: Step) -> i64 {
    match step {
        // Weekends differ, so fewer weeks could look like a lasting change.
        Step::Hour => 28 * 24,
        Step::Day => 28,
        Step::Week => 26,
        Step::Month => 24,
    }
}

/// A repeating difference, such as one for each day of the week.
struct Factor {
    kind: PatternKind,
    /// Which part each value is in.
    of: Vec<i64>,
    /// The parts there are. The first is what the others are compared with.
    parts: Vec<i64>,
    /// The column of the second part. The others follow.
    column: usize,
}

impl Factor {
    fn new(kind: PatternKind, spots: &[Spot]) -> Factor {
        let of: Vec<i64> = spots
            .iter()
            .map(|spot| {
                let day = spot.time.div_euclid(DAY);
                match kind {
                    PatternKind::Weekday => dates::weekday(day),
                    PatternKind::Hour => spot.time.rem_euclid(DAY) / dates::HOUR,
                    PatternKind::WeekOfMonth => (dates::date(day).2 - 1) / 7 + 1,
                    PatternKind::Month => dates::date(day).1,
                    PatternKind::Quarter => (dates::date(day).1 - 1) / 3 + 1,
                }
            })
            .collect();
        let mut parts = of.clone();
        parts.sort_unstable();
        parts.dedup();
        Factor { kind, of, parts, column: 0 }
    }

    fn columns(&self) -> Vec<usize> {
        (self.column..self.column + self.parts.len() - 1).collect()
    }

    /// How far each part is from their average.
    fn effects(&self, b: &[f64]) -> Vec<f64> {
        let own: Vec<f64> = std::iter::once(0.0).chain(self.columns().into_iter().map(|c| b[c])).collect();
        let middle = own.iter().sum::<f64>() / own.len() as f64;
        own.iter().map(|e| e - middle).collect()
    }
}

/// What values depend on: a level, a slope, patterns, and perhaps a lasting change.
struct Design {
    rows: Vec<Row>,
    size: usize,
    factors: Vec<Factor>,
    change: Option<i64>,
}

const SLOPE: usize = 1;

impl Design {
    /// `kinds` are the patterns to allow for. Without a slope, its column stays empty.
    fn new(spots: &[Spot], kinds: &[PatternKind], change: Option<i64>, slope: bool) -> Design {
        let (first, last) = (spots[0].slot, spots[spots.len() - 1].slot);
        let length = (last - first + 1) as f64;
        let middle = (first + last) as f64 / 2.0;
        let mut size = if slope { 2 } else { 1 };
        let mut factors = vec![];
        for kind in kinds {
            let mut factor = Factor::new(*kind, spots);
            if factor.parts.len() > 1 {
                factor.column = size;
                size += factor.parts.len() - 1;
                factors.push(factor);
            }
        }
        if change.is_some() {
            size += 1;
        }
        let rows = spots
            .iter()
            .enumerate()
            .map(|(i, spot)| {
                let mut row: Row = vec![(0, 1.0)];
                if slope {
                    row.push((SLOPE, (spot.slot as f64 - middle) / length));
                }
                for factor in &factors {
                    let part = factor.parts.binary_search(&factor.of[i]).unwrap_or(0);
                    if part > 0 {
                        row.push((factor.column + part - 1, 1.0));
                    }
                }
                if change.is_some_and(|slot| spot.slot >= slot) {
                    row.push((size - 1, 1.0));
                }
                row
            })
            .collect();
        Design { rows, size, factors, change }
    }

    /// Whether there are enough values to fit it.
    fn suits(&self, count: usize) -> bool {
        count >= 2 * self.size + 4
    }

    /// The level at a date, without patterns.
    fn trend(&self, i: usize, b: &[f64]) -> f64 {
        let mut level = dot(&self.rows[i], b);
        for factor in &self.factors {
            let part = factor.parts.binary_search(&factor.of[i]).unwrap_or(0);
            level -= factor.effects(b)[part];
        }
        level
    }
}

/// Values as they're fitted: as they are, or as logarithms, for values that vary by a percentage.
struct Scale {
    logs: bool,
    y: Vec<f64>,
    /// The least spread, so that values on a perfectly straight line aren't judged by rounding errors.
    least: f64,
}

impl Scale {
    fn back(&self, value: f64) -> f64 {
        if self.logs { value.exp() } else { value }
    }
}

fn compare(analysis: &mut Analysis, step: Step, spots: &[Spot], confidence: u32) {
    let chance = 1.0 - f64::from(confidence) / 100.0;
    let span = spots[spots.len() - 1].slot - spots[0].slot + 1;
    let need = history(step);
    let in_days = |slots: i64| {
        if step == Step::Hour { slots / 24 } else { slots }
    };
    if span < need {
        analysis.limit = Some(Limit::History { have: in_days(span), need: in_days(need) });
        return;
    }
    let values: Vec<f64> = spots.iter().map(|s| s.value).collect();
    if values.iter().all(|v| *v == values[0]) {
        analysis.limit = Some(Limit::Constant);
        return;
    }

    let mut kinds = match step {
        Step::Hour => vec![PatternKind::Hour, PatternKind::Weekday],
        Step::Day => vec![PatternKind::Weekday],
        Step::Week => vec![],
        Step::Month if span >= 36 => vec![PatternKind::Month],
        Step::Month => vec![],
    };
    let slots: Vec<i64> = spots.iter().map(|s| s.slot).collect();
    let positive = values.iter().all(|v| *v >= 0.0);
    let mut design = Design::new(spots, &kinds, None, true);
    if !design.suits(spots.len()) {
        analysis.limit = Some(Limit::History { have: in_days(spots.len() as i64), need: in_days(need) });
        return;
    }
    let (scale, mut fit) = choose_scale(&values, &design, &slots);

    // Once the latest period is known to be different, it doesn't say what's normal. Being at the end,
    // it would tilt the trend, and so make the month before it look different too.
    let last = slots[slots.len() - 1];
    let first_of_latest = last - latest(step) + 1;
    let judge = |design: &Design, kind, from, to, aside| {
        judge_period(design, &scale, spots, &slots, step, chance, positive, kind, from, to, aside)
    };
    let normal_until = |latest: &Option<Period>| {
        if latest.as_ref().is_some_and(|l| l.place != Place::Inside) { first_of_latest } else { i64::MAX }
    };
    // Fits the values before `aside`.
    let refit = |design: &Design, aside| {
        let kept = slots.partition_point(|slot| *slot < aside);
        stats::fit(&design.rows[..kept], &scale.y[..kept], &slots[..kept], design.size, scale.least)
    };

    let aside = normal_until(&judge(&design, PeriodKind::Latest, first_of_latest, last, i64::MAX));
    if step == Step::Day && whole_months(spots) >= 3 {
        let more: Vec<PatternKind> = kinds.iter().copied().chain([PatternKind::WeekOfMonth]).collect();
        let wider = Design::new(spots, &more, None, true);
        if wider.suits(spots.len()) {
            let columns = wider.factors.last().map(Factor::columns).unwrap_or_default();
            if stats::together_chance(&refit(&wider, aside), &columns) < PATTERN_CHANCE {
                fit = refit(&wider, i64::MAX);
                (kinds, design) = (more, wider);
            }
        }
    }
    // Judged before looking for a lasting change, which could explain some of the wandering away.
    let earlier = slots.partition_point(|slot| *slot < aside);
    let wandering = wanders(&refit(&design, aside), earlier);
    if !wandering && let Some(slot) = find_change(spots, &kinds, &scale, &slots, &fit, latest(step)) {
        design = Design::new(spots, &kinds, Some(slot), true);
    }
    if wandering {
        analysis.limit = Some(Limit::Wanders);
        return;
    }
    analysis.latest = judge(&design, PeriodKind::Latest, first_of_latest, last, i64::MAX);
    let aside = normal_until(&analysis.latest);
    let fit = refit(&design, aside);

    let level = scale.back(stats::median(&(0..spots.len()).map(|i| design.trend(i, &fit.b)).collect::<Vec<_>>()));
    let share_of = (positive && level > 0.0).then_some(level);
    analysis.trend = Some(judge_trend(&fit, &scale, step, span, share_of, chance));
    analysis.change = design.change.map(|slot| describe_change(&design, &fit, &scale, spots, slot, step, positive));
    let earlier = slots.partition_point(|slot| *slot < aside);
    analysis.patterns = ways_to_compare(step)
        .iter()
        .filter_map(|&kind| {
            let repeats = repeats(kind, step, spots);
            let describe = |factor: &Factor, fit: &Fit| {
                let clear = repeats && stats::together_chance(fit, &factor.columns()) < PATTERN_CHANCE;
                describe_pattern(factor, fit, &scale, level, share_of, repeats, clear)
            };
            if let Some(factor) = design.factors.iter().find(|factor| factor.kind == kind) {
                return Some(describe(factor, &fit));
            }
            // The expected range doesn't need this one, so it's added to what it does need. Months
            // that come only once can't be told from a trend, so there they're compared as they are.
            let yearly = matches!(kind, PatternKind::Month | PatternKind::Quarter);
            let moves = repeats || !yearly;
            let mut others = kinds.clone();
            others.retain(|other| !(yearly && *other == PatternKind::Month));
            others.push(kind);
            let own = Design::new(&spots[..earlier], &others, design.change.filter(|_| moves), moves);
            let factor = own.factors.iter().find(|factor| factor.kind == kind)?;
            if earlier < own.size + 4 {
                return None;
            }
            let fit = stats::fit(&own.rows, &scale.y[..earlier], &slots[..earlier], own.size, scale.least);
            Some(describe(factor, &fit))
        })
        .collect();

    let small = positive && values.iter().all(|v| v.fract() == 0.0) && stats::median(&values) < 5.0;
    if small {
        analysis.notes.push(Note::SmallCounts);
    }
    analysis.values = judge_values(&design, &fit, &scale, spots, step, chance, positive, small);
    if !small {
        analysis.outside_by_chance = Some(chance * spots.len() as f64);
    }

    if matches!(step, Step::Hour | Step::Day) {
        for kind in [PeriodKind::Week, PeriodKind::Month] {
            for (from, to) in calendar(spots, step, kind) {
                analysis.periods.extend(judge(&design, kind, from, to, aside));
            }
        }
    }

    let trending =
        analysis.trend.as_ref().is_some_and(|t| matches!(t.direction, Direction::Increasing | Direction::Decreasing));
    if span < year(step) && (trending || analysis.change.is_some()) {
        analysis.notes.push(Note::UnderAYear);
    }
}

/// Fits both ways, if it can, and keeps the one that makes the values likelier.
fn choose_scale(values: &[f64], design: &Design, slots: &[i64]) -> (Scale, Fit) {
    let size = stats::median(&values.iter().map(|v| v.abs()).collect::<Vec<_>>());
    let (low, high) = values.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), v| (l.min(*v), h.max(*v)));
    let plain = Scale { logs: false, y: values.to_vec(), least: 1e-6 * size.max(high - low) };
    let plain_fit = stats::fit(&design.rows, &plain.y, slots, design.size, plain.least);
    if low <= 0.0 {
        return (plain, plain_fit);
    }
    let logs = Scale { logs: true, y: values.iter().map(|v| v.ln()).collect(), least: 1e-6 };
    let logs_fit = stats::fit(&design.rows, &logs.y, slots, design.size, logs.least);
    // Stretching values changes how likely they are, which the sum makes up for.
    if logs_fit.likelihood - logs.y.iter().sum::<f64>() > plain_fit.likelihood {
        (logs, logs_fit)
    } else {
        (plain, plain_fit)
    }
}

fn whole_months(spots: &[Spot]) -> usize {
    calendar(spots, Step::Day, PeriodKind::Month).len()
}

/// The complete calendar weeks or months, newest first, as their first and last slots.
fn calendar(spots: &[Spot], step: Step, kind: PeriodKind) -> Vec<(i64, i64)> {
    let per_day = if step == Step::Hour { 24 } else { 1 };
    let (first, last) = (&spots[0], &spots[spots.len() - 1]);
    let first_day = first.time.div_euclid(DAY);
    // The slot of a day's first hour, or of the day.
    let slot = |day: i64| {
        first.slot + (day - first_day) * per_day
            - if per_day == 24 { first.time.rem_euclid(DAY) / dates::HOUR } else { 0 }
    };
    let mut day = last.time.div_euclid(DAY) + 1;
    let mut found = vec![];
    loop {
        // `day` is the day after a period. Step back to one that starts a period.
        let (year, month, date) = dates::date(day);
        let start = match kind {
            PeriodKind::Month if date == 1 => {
                if month == 1 {
                    dates::days(year - 1, 12, 1)
                } else {
                    dates::days(year, month - 1, 1)
                }
            }
            PeriodKind::Month => {
                day = dates::days(year, month, 1);
                continue;
            }
            _ if dates::weekday(day) == 1 => day - 7,
            _ => {
                day -= dates::weekday(day) - 1;
                continue;
            }
        };
        if slot(start) < first.slot || found.len() == MOST_PERIODS {
            return found;
        }
        if slot(day) - 1 <= last.slot {
            found.push((slot(start), slot(day) - 1));
        }
        day = start;
    }
}

/// Looks for the date that splits the values into two levels best, and says
/// whether that explains them clearly better than a trend.
fn find_change(
    spots: &[Spot],
    kinds: &[PatternKind],
    scale: &Scale,
    slots: &[i64],
    trend: &Fit,
    latest: i64,
) -> Option<i64> {
    let n = spots.len();
    if n < 2 * CHANGE_FROM_END + 2 {
        return None;
    }
    let attempt = |at: usize| {
        let design = Design::new(spots, kinds, Some(slots[at]), false);
        let fit = stats::fit(&design.rows, &scale.y, slots, design.size, scale.least);
        let column = design.size - 1;
        let error = (fit.variance * fit.uncertainty.at(column, column)).sqrt();
        ((fit.b[column] / error).abs(), fit.likelihood)
    };
    // Every few dates at first, then each one around the best.
    let (from, to) = (CHANGE_FROM_END, n - CHANGE_FROM_END);
    let stride = ((to - from) / 24).max(1);
    let best_of = |places: &mut dyn Iterator<Item = usize>| {
        places.map(|at| (at, attempt(at))).fold(None, |best: Option<(usize, (f64, f64))>, next| match best {
            Some(kept) if kept.1.1 >= next.1.1 => Some(kept),
            _ => Some(next),
        })
    };
    let mut best = best_of(&mut (from..=to).step_by(stride))?;
    let mut width = stride;
    while width > 1 {
        let finer = (width / 4).max(1);
        let near = (best.0.saturating_sub(width).max(from)..=(best.0 + width).min(to)).step_by(finer);
        best = best_of(&mut near.chain([best.0]))?;
        width = finer;
    }
    let (at, (strength, likelihood)) = best;
    if strength <= CHANGE_LIMIT || likelihood <= trend.likelihood + CHANGE_MARGIN {
        return None;
    }
    // One different last week isn't a new level, so the change must show without it too.
    let earlier = slots.partition_point(|slot| *slot <= slots[n - 1] - latest);
    let design = Design::new(&spots[..earlier], kinds, Some(slots[at]), false);
    if !design.suits(earlier) {
        return None;
    }
    let fit = stats::fit(&design.rows, &scale.y[..earlier], &slots[..earlier], design.size, scale.least);
    let column = design.size - 1;
    let error = (fit.variance * fit.uncertainty.at(column, column)).sqrt();
    (fit.b[column].abs() > CHANGE_CONFIRMED * error).then_some(slots[at])
}

fn judge_trend(fit: &Fit, scale: &Scale, step: Step, span: i64, level: Option<f64>, chance: f64) -> Trend {
    let slope = fit.b[SLOPE];
    let error = (fit.variance * fit.uncertainty.at(SLOPE, SLOPE)).sqrt();
    let reach = stats::t_limit(chance, fit.df) * error;
    let by_chance = stats::t_chance(slope / error, fit.df);
    let (per, steps) = match step {
        Step::Hour => (Per::Week, 7.0 * 24.0),
        Step::Day => (Per::Month, 365.25 / 12.0),
        Step::Week => (Per::Month, 365.25 / 12.0 / 7.0),
        Step::Month => (Per::Year, 12.0),
    };
    // The slope is for the whole chart, on the fitted scale.
    let range = |part: f64, change: &dyn Fn(f64) -> f64| Range {
        value: change(slope * part),
        low: change((slope - reach) * part),
        high: change((slope + reach) * part),
    };
    let part = steps / span as f64;
    let as_share = |v: f64| {
        if scale.logs { v.exp_m1() } else { v / level.unwrap_or(1.0) }
    };
    let share = level.map(|_| range(part, &as_share));
    let overall = level.map(|_| range(1.0, &as_share));
    let as_amount = |v: f64| {
        if scale.logs { v.exp_m1() * level.unwrap_or(1.0) } else { v }
    };
    let direction = if by_chance < chance {
        if slope > 0.0 { Direction::Increasing } else { Direction::Decreasing }
    } else if overall.is_some_and(|o| o.low >= -STEADY && o.high <= STEADY) {
        Direction::Steady
    } else {
        Direction::Unclear
    };
    Trend { direction, per, amount: range(part, &as_amount), share, overall, chance: by_chance }
}

fn describe_change(
    design: &Design,
    fit: &Fit,
    scale: &Scale,
    spots: &[Spot],
    slot: i64,
    step: Step,
    positive: bool,
) -> Change {
    let at = spots.iter().position(|s| s.slot >= slot).unwrap_or(0);
    let after = design.trend(at, &fit.b);
    let before = after - fit.b[design.size - 1];
    let (before, after) = (scale.back(before), scale.back(after));
    Change {
        at: step.write(spots[at].time),
        before,
        after,
        share: (positive && before > 0.0).then(|| after / before - 1.0),
    }
}

fn describe_pattern(
    factor: &Factor,
    fit: &Fit,
    scale: &Scale,
    level: f64,
    share_of: Option<f64>,
    repeats: bool,
    clear: bool,
) -> Pattern {
    let effects = factor.effects(&fit.b);
    // Logarithms average to a lower level than the parts themselves do, by a lot if some are far lower.
    let average = effects.iter().map(|e| e.exp()).sum::<f64>() / effects.len() as f64;
    let parts = factor
        .parts
        .iter()
        .zip(effects)
        .map(|(&part, effect)| {
            if scale.logs {
                let above = effect.exp() - average;
                Part { part, amount: above * level, share: Some(above / average) }
            } else {
                Part { part, amount: effect, share: share_of.map(|l| effect / l) }
            }
        })
        .collect();
    Pattern { kind: factor.kind, repeats, clear, parts }
}

#[allow(clippy::too_many_arguments)]
fn judge_values(
    design: &Design,
    fit: &Fit,
    scale: &Scale,
    spots: &[Spot],
    step: Step,
    chance: f64,
    positive: bool,
    small: bool,
) -> Vec<Judged> {
    let n = spots.len();
    // The fit may leave out the latest ones, which then don't count toward the range either.
    let kept = fit.left.len();
    let mut far = if small { vec![] } else { far_values(&fit.left, design.size, scale.least, FAR_CHANCE / n as f64) };
    // Values far outside would widen everyone's range, so they don't count toward it.
    let rest: Vec<f64> = (0..kept).filter(|i| !far.contains(i)).map(|i| fit.left[i]).collect();
    let tails = stats::tails(&rest, design.size, scale.least);
    if !small {
        let limit = stats::t_limit(FAR_CHANCE / n as f64, tails.df.min(fit.df)) * tails.scale;
        far.extend((kept..n).filter(|&i| (scale.y[i] - dot(&design.rows[i], &fit.b)).abs() > limit));
    }
    let reach = stats::t_limit(chance, tails.df.min(fit.df)) * tails.scale;
    let floor = |v: f64| if positive { v.max(0.0) } else { v };
    (0..n)
        .map(|i| {
            let middle = dot(&design.rows[i], &fit.b);
            let (low, high) = (floor(scale.back(middle - reach)), scale.back(middle + reach));
            let value = spots[i].value;
            let far = far.contains(&i);
            let place = if value > high {
                Place::Above
            } else if value < low {
                Place::Below
            } else {
                Place::Inside
            };
            Judged {
                at: step.write(spots[i].time),
                value,
                filled: spots[i].filled,
                expected: floor(scale.back(middle)),
                trend: floor(scale.back(design.trend(i, &fit.b))),
                low: (!small).then_some(low),
                high: (!small).then_some(high),
                place: (!small).then_some(place),
                far: far && place != Place::Inside,
            }
        })
        .collect()
}

/// Finds the values that chance hardly explains. Each is judged by how the
/// others vary, since an extreme value would widen its own range and hide in it.
fn far_values(left: &[f64], used: usize, least: f64, chance: f64) -> Vec<usize> {
    let mut order: Vec<usize> = (0..left.len()).collect();
    order.sort_by(|a, b| left[*b].abs().total_cmp(&left[*a].abs()));
    let mut found = 0;
    for tried in 1..=(left.len() / 20).clamp(1, 10) {
        let rest: Vec<f64> = order[tried..].iter().map(|&i| left[i]).collect();
        let tails = stats::tails(&rest, used, least);
        let df = tails.df.min((rest.len() as f64 - used as f64).max(1.0));
        // Without the values further out, the rest vary less than they really do.
        let chance = if tried == 1 { chance } else { chance / 10.0 };
        if left[order[tried - 1]].abs() > stats::t_limit(chance, df) * tails.scale {
            // Those before it are further out still, even if together they hid each other.
            found = tried;
        }
    }
    order.truncate(found);
    order
}

/// Compares a stretch of time with what all the other values lead to expect of
/// it, but for those from `aside` on.
#[allow(clippy::too_many_arguments)]
fn judge_period(
    design: &Design,
    scale: &Scale,
    spots: &[Spot],
    slots: &[i64],
    step: Step,
    chance: f64,
    positive: bool,
    kind: PeriodKind,
    from: i64,
    to: i64,
    aside: i64,
) -> Option<Period> {
    let inside: Vec<usize> = (0..spots.len()).filter(|&i| (from..=to).contains(&slots[i])).collect();
    let of = (to - from + 1) as usize;
    let outside: Vec<usize> =
        (0..spots.len()).filter(|&i| !(from..=to).contains(&slots[i]) && slots[i] < aside).collect();
    if inside.len() * 2 < of || !design.suits(outside.len()) {
        return None;
    }
    let rows: Vec<Row> = outside.iter().map(|&i| design.rows[i].clone()).collect();
    let y: Vec<f64> = outside.iter().map(|&i| scale.y[i]).collect();
    let at: Vec<i64> = outside.iter().map(|&i| slots[i]).collect();
    let fit = stats::fit(&rows, &y, &at, design.size, scale.least);

    // How uncertain each value is, and how much each pair moves together.
    let count = inside.len() as f64;
    let middles: Vec<f64> = inside.iter().map(|&i| dot(&design.rows[i], &fit.b)).collect();
    let powers: Vec<f64> = (0..of).map(|gap| fit.spread * fit.spread * fit.carry.powi(gap as i32)).collect();
    let together = |a: usize, b: usize| {
        powers[(slots[inside[b]] - slots[inside[a]]).unsigned_abs() as usize]
            + fit.variance * fit.uncertainty.between(&design.rows[inside[a]], &design.rows[inside[b]])
    };
    let average = inside.iter().map(|&i| spots[i].value).sum::<f64>() / count;
    let limit = stats::t_limit(chance, fit.df);
    let mut sum = 0.0;
    let mut variance = 0.0;
    let means: Vec<f64> = if scale.logs {
        (0..inside.len()).map(|a| (middles[a] + together(a, a) / 2.0).exp()).collect()
    } else {
        middles.clone()
    };
    for a in 0..inside.len() {
        sum += means[a];
        for b in a..inside.len() {
            let shared = if scale.logs { means[a] * means[b] * together(a, b).exp_m1() } else { together(a, b) };
            variance += if a == b { shared } else { 2.0 * shared };
        }
    }
    let mean = sum / count;
    let error = variance.max(0.0).sqrt() / count;
    // A sum of values that vary by a percentage varies by one too, nearly.
    let (expected, low, high, distance) = if scale.logs {
        let width = (error / mean).powi(2).ln_1p().sqrt();
        let middle = mean.ln() - width * width / 2.0;
        (middle.exp(), (middle - limit * width).exp(), (middle + limit * width).exp(), (average.ln() - middle) / width)
    } else {
        let low = mean - limit * error;
        (mean, if positive { low.max(0.0) } else { low }, mean + limit * error, (average - mean) / error)
    };
    let write = |i: usize| step.write(spots[i].time);
    Some(Period {
        kind,
        from: write(inside[0]),
        to: write(inside[inside.len() - 1]),
        count: inside.len(),
        of,
        average,
        expected,
        low,
        high,
        place: if average > high {
            Place::Above
        } else if average < low {
            Place::Below
        } else {
            Place::Inside
        },
        chance: stats::t_chance(distance, fit.df),
    })
}
