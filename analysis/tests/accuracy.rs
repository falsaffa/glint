//! How often the analysis may be wrong. The made-up charts are the same on
//! every run, so these pass or fail for good. `make analysis-accuracy` measures
//! more kinds of charts.

use glint_analysis::analysis::{Analysis, PatternKind, PeriodKind, Place, analyze};
use glint_analysis::made_up::{Chance, Noise, request, values};
use glint_analysis::timeline::{Limit, Step};

fn charts(count: u32, step: Step, length: usize, noise: Noise, change: impl Fn(usize) -> f64 + Sync) -> Vec<Analysis> {
    std::thread::scope(|scope| {
        let change = &change;
        let workers: Vec<_> = (0..8)
            .map(|t| {
                scope.spawn(move || {
                    (0..count)
                        .filter(|seed| seed % 8 == t)
                        .map(|seed| {
                            let y = values(&mut Chance::new(seed), noise, step, length);
                            let y: Vec<_> = y.iter().enumerate().map(|(i, v)| Some(v * change(i))).collect();
                            analyze(&request(step, &y, 95))
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers.into_iter().flat_map(|w| w.join().unwrap()).collect()
    })
}

fn percent(of: &[Analysis], is: impl Fn(&Analysis) -> bool) -> f64 {
    100.0 * of.iter().filter(|a| is(a)).count() as f64 / of.len() as f64
}

fn trend(a: &Analysis, chance: f64) -> bool {
    a.trend.as_ref().is_some_and(|t| t.chance < chance)
}

fn latest(a: &Analysis, chance: f64) -> bool {
    a.latest.as_ref().is_some_and(|p| p.chance < chance)
}

const KINDS: [Noise; 5] =
    [Noise::Plain(0.0), Noise::Plain(0.3), Noise::Plain(0.6), Noise::Percentage(0.25), Noise::Spiky];

#[test]
fn few_charts_say_something_when_nothing_is_happening() {
    for (step, length, count) in [
        (Step::Day, 30, 400),
        (Step::Day, 90, 400),
        (Step::Day, 365, 200),
        (Step::Hour, 672, 120),
        (Step::Week, 105, 400),
    ] {
        for noise in KINDS {
            let all = charts(count, step, length, noise, |_| 1.0);
            for chance in [0.10, 0.05, 0.01] {
                // What the confidence promises, with room for luck among this many charts.
                // Very spiky values are a little less sure.
                let promised: f64 = chance * 1.15 + if noise == Noise::Spiky { 0.02 } else { 0.0 };
                let most = 100.0 * (promised + 3.5 * (promised * (1.0 - promised) / f64::from(count)).sqrt());
                let trends = percent(&all, |a| trend(a, chance));
                let periods = percent(&all, |a| latest(a, chance));
                assert!(trends <= most, "{step:?} {length} {noise:?}: {trends}% have a trend at {chance}");
                assert!(
                    periods <= most,
                    "{step:?} {length} {noise:?}: {periods}% have a different last period at {chance}"
                );
            }
            let changes = percent(&all, |a| a.change.is_some());
            assert!(changes <= 3.0, "{step:?} {length} {noise:?}: {changes}% have a lasting change");
            if noise != Noise::Spiky {
                let far = percent(&all, |a| a.values.iter().any(|v| v.far));
                assert!(far <= 12.0, "{step:?} {length} {noise:?}: {far}% have a value far outside");
            }
        }
    }
}

#[test]
fn values_that_wander_have_no_usual_level() {
    for (step, length) in [(Step::Day, 90), (Step::Day, 365), (Step::Week, 105)] {
        let all = charts(120, step, length, Noise::Wandering, |_| 1.0);
        assert!(percent(&all, |a| a.limit == Some(Limit::Wanders)) >= 90.0);
    }
}

#[test]
fn it_catches_what_is_happening() {
    let noise = Noise::Plain(0.3);
    let run = |change: &(dyn Fn(usize) -> f64 + Sync)| charts(300, Step::Day, 90, noise, change);
    let week = |by: f64| run(&move |i| if i >= 83 { 1.0 - by } else { 1.0 });
    let twenty = week(0.2);
    assert!(percent(&twenty, |a| latest(a, 0.10)) >= 75.0);
    assert!(percent(&twenty, |a| latest(a, 0.05)) >= 60.0);
    assert!(percent(&twenty, |a| latest(a, 0.01)) >= 35.0);
    assert!(percent(&week(0.3), |a| latest(a, 0.05)) >= 90.0);
    // A low last week is a different week, not a new level.
    assert!(percent(&week(0.3), |a| a.change.is_some()) <= 3.0);
    let day = run(&|i| if i == 60 { 0.5 } else { 1.0 });
    assert!(percent(&day, |a| a.values[60].far) >= 80.0);
    assert!(percent(&run(&|i| 1.0 + 0.4 * i as f64 / 90.0), |a| trend(a, 0.05)) >= 80.0);
    let drop = run(&|i| if i >= 60 { 0.75 } else { 1.0 });
    assert!(percent(&drop, |a| a.change.is_some()) >= 88.0);
    let year = charts(80, Step::Day, 365, noise, |i| 1.0 + 0.2 * i as f64 / 365.0);
    assert!(percent(&year, |a| trend(a, 0.05)) >= 80.0);
}

#[test]
fn few_ordinary_weeks_and_months_look_different_even_beside_a_low_last_week() {
    for low in [1.0, 0.7, 0.5] {
        for noise in [Noise::Plain(0.0), Noise::Plain(0.3), Noise::Percentage(0.25)] {
            let all = charts(400, Step::Day, 98, noise, |i| if i >= 91 { low } else { 1.0 });
            for kind in [PeriodKind::Week, PeriodKind::Month] {
                // The last week begins on August 31, a Monday.
                let periods =
                    || all.iter().flat_map(|a| &a.periods).filter(|p| p.kind == kind && *p.to < *"2026-08-31");
                let different = periods().filter(|p| p.place != Place::Inside).count();
                let share = 100.0 * different as f64 / periods().count() as f64;
                assert!(share <= 5.0, "{noise:?}, last week times {low}: {share}% of each {kind:?} look different");
            }
        }
    }
}

#[test]
fn a_low_last_week_is_not_a_trend() {
    for low in [0.8, 0.7, 0.5] {
        for noise in [Noise::Plain(0.0), Noise::Plain(0.3), Noise::Percentage(0.25)] {
            let all = charts(400, Step::Day, 90, noise, |i| if i >= 83 { low } else { 1.0 });
            let trends = percent(&all, |a| trend(a, 0.05));
            assert!(trends <= 9.0, "{noise:?}, last week times {low}: {trends}% have a trend");
        }
    }
    // Nor does it hide in the range that it would widen.
    let all = charts(400, Step::Day, 90, Noise::Plain(0.3), |i| if i >= 83 { 0.5 } else { 1.0 });
    let below = |a: &Analysis| a.values.iter().skip(83).filter(|v| v.place == Some(Place::Below)).count();
    assert!(percent(&all, |a| below(a) >= 6) >= 90.0);
    // Nor does it look like values with no usual level.
    let short = charts(400, Step::Day, 60, Noise::Plain(0.3), |i| if i >= 53 { 0.5 } else { 1.0 });
    assert!(percent(&short, |a| a.limit == Some(Limit::Wanders)) <= 5.0);
}

#[test]
fn a_week_can_be_different_without_any_day_standing_out() {
    let mut all = charts(400, Step::Day, 90, Noise::Plain(0.0), |i| if i >= 83 { 0.8 } else { 1.0 });
    all.retain(|a| a.latest.as_ref().is_some_and(|l| l.place == Place::Below));
    assert!(all.len() >= 340);
    assert!(percent(&all, |a| a.values[83..].iter().all(|v| !v.far)) >= 80.0);
}

#[test]
fn few_charts_have_a_pattern_that_is_not_there() {
    use PatternKind::{Month, Quarter, WeekOfMonth};
    for (step, length, count) in [(Step::Day, 90, 400), (Step::Day, 760, 80), (Step::Week, 110, 400)] {
        for noise in KINDS {
            let all = charts(count, step, length, noise, |_| 1.0);
            for kind in [WeekOfMonth, Month, Quarter] {
                let clear = percent(&all, |a| a.patterns.iter().any(|p| p.kind == kind && p.clear));
                assert!(clear <= 5.0, "{step:?} {length} {noise:?}: {clear}% have a pattern by {kind:?}");
            }
        }
    }
}
