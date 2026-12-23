//! Measures how often the analysis is wrong when nothing is happening, and how
//! much it catches when something is. Run it with `make analysis-accuracy`.

use glint_analysis::analysis::{Analysis, Direction, PatternKind, analyze};
use glint_analysis::made_up::{Chance, Noise, request, values};
use glint_analysis::timeline::{Limit, Step};

fn many(charts: usize, make: impl Fn(u32) -> Analysis + Sync) -> Vec<Analysis> {
    let threads = std::thread::available_parallelism().map_or(4, usize::from).min(8);
    std::thread::scope(|scope| {
        let make = &make;
        let workers: Vec<_> = (0..threads)
            .map(|t| {
                scope
                    .spawn(move || (0..charts).filter(|i| i % threads == t).map(|i| make(i as u32)).collect::<Vec<_>>())
            })
            .collect();
        workers.into_iter().flat_map(|w| w.join().unwrap()).collect()
    })
}

fn share(of: &[Analysis], is: impl Fn(&Analysis) -> bool) -> f64 {
    100.0 * of.iter().filter(|a| is(a)).count() as f64 / of.len() as f64
}

fn trend(a: &Analysis, chance: f64) -> bool {
    a.trend.as_ref().is_some_and(|t| t.chance < chance)
}
fn latest(a: &Analysis, chance: f64) -> bool {
    a.latest.as_ref().is_some_and(|p| p.chance < chance)
}

fn main() {
    let charts: usize = std::env::args().nth(1).and_then(|n| n.parse().ok()).unwrap_or(400);
    let kinds = [
        ("ordinary", Noise::Plain(0.0)),
        ("carry-over 0.3", Noise::Plain(0.3)),
        ("carry-over 0.6", Noise::Plain(0.6)),
        ("by 25%", Noise::Percentage(0.25)),
        ("by 50%", Noise::Percentage(0.5)),
        ("spiky", Noise::Spiky),
        ("5 a step", Noise::Count(5.0)),
        ("20 a step", Noise::Count(20.0)),
        ("wandering", Noise::Wandering),
    ];
    println!("NOTHING IS HAPPENING. Percent of {charts} charts that say something is, at 90 / 95 / 99%");
    println!(
        "{:30} {:>18} {:>18} {:>7} {:>7} {:>9} {:>8} {:>8} {:>6}",
        "", "trend", "latest", "far", "change", "out@95", "pattern", "refused", "logs?"
    );
    for (step, count) in [
        (Step::Day, 30),
        (Step::Day, 90),
        (Step::Day, 365),
        (Step::Hour, 28 * 24),
        (Step::Hour, 60 * 24),
        (Step::Week, 28),
        (Step::Week, 105),
        (Step::Month, 26),
        (Step::Month, 49),
    ] {
        for (name, noise) in kinds {
            let charts = if step == Step::Hour || count > 300 { charts / 4 } else { charts };
            let all = many(charts, |seed| {
                let mut chance = Chance::new(seed);
                let y: Vec<_> = values(&mut chance, noise, step, count).into_iter().map(Some).collect();
                analyze(&request(step, &y, 95))
            });
            let outside: f64 = all
                .iter()
                .map(|a| {
                    let judged = a.values.iter().filter(|v| v.place.is_some()).count().max(1) as f64;
                    a.values
                        .iter()
                        .filter(|v| v.place.is_some_and(|p| p != glint_analysis::analysis::Place::Inside))
                        .count() as f64
                        / judged
                })
                .sum::<f64>()
                / all.len() as f64
                * 100.0;
            println!(
                "{:30} {:5.1} {:5.1} {:5.1}  {:5.1} {:5.1} {:5.1} {:7.1} {:7.1} {:8.1}% {:8.1} {:8.1} {:6.1}",
                format!("{step:?} {count}, {name}"),
                share(&all, |a| trend(a, 0.10)),
                share(&all, |a| trend(a, 0.05)),
                share(&all, |a| trend(a, 0.01)),
                share(&all, |a| latest(a, 0.10)),
                share(&all, |a| latest(a, 0.05)),
                share(&all, |a| latest(a, 0.01)),
                share(&all, |a| a.values.iter().any(|v| v.far)),
                share(&all, |a| a.change.is_some()),
                outside,
                share(&all, |a| a.patterns.iter().any(|p| p.kind == PatternKind::WeekOfMonth && p.clear)),
                share(&all, |a| a.limit == Some(Limit::Wanders)),
                share(&all, |a| a.values.first().is_some_and(|v| v
                    .high
                    .is_some_and(|h| (h - v.expected) > 1.0001 * (v.expected - v.low.unwrap())))),
            );
        }
    }

    println!("\nSOMETHING IS HAPPENING. Days vary by 12%, with a carry-over of 0.3. Percent caught at 90 / 95 / 99%");
    let mut rows = vec![];
    for count in [90usize, 365] {
        let charts = if count > 300 { charts / 4 } else { charts };
        let run = |change: &(dyn Fn(usize) -> f64 + Sync)| {
            many(charts, |seed| {
                let mut chance = Chance::new(seed + 50_000);
                let y: Vec<_> = values(&mut chance, Noise::Plain(0.3), Step::Day, count)
                    .iter()
                    .enumerate()
                    .map(|(i, v)| Some(v * change(i)))
                    .collect();
                analyze(&request(Step::Day, &y, 95))
            })
        };
        for by in [0.1, 0.2, 0.3] {
            let all = run(&|i| if i + 7 >= count { 1.0 - by } else { 1.0 });
            rows.push(format!(
                "{count} days, last week down {:.0}%, called a change {:.1}: {:.0} / {:.0} / {:.0}",
                by * 100.0,
                share(&all, |a| a.change.is_some()),
                share(&all, |a| latest(a, 0.1)),
                share(&all, |a| latest(a, 0.05)),
                share(&all, |a| latest(a, 0.01))
            ));
        }
        for by in [0.4, 0.5, 0.6] {
            let all = run(&|i| if i == 60 { 1.0 - by } else { 1.0 });
            rows.push(format!(
                "{count} days, one day down {:.0}%: far {:.0}, outside at 95% {:.0}",
                by * 100.0,
                share(&all, |a| a.values[60].far),
                share(&all, |a| a.values[60].place != Some(glint_analysis::analysis::Place::Inside))
            ));
        }
        let all = run(&|i| if [40, 41, 60].contains(&i) { 0.4 } else { 1.0 });
        rows.push(format!(
            "{count} days, three days down 60%: all three far {:.0}",
            share(&all, |a| [40, 41, 60].iter().all(|i| a.values[*i].far))
        ));
        for by in [0.1, 0.2, 0.4] {
            let all = run(&|i| 1.0 + by * i as f64 / count as f64);
            rows.push(format!(
                "{count} days, up {:.0}% over the chart: {:.0} / {:.0} / {:.0}, called a change {:.0}",
                by * 100.0,
                share(&all, |a| trend(a, 0.1)),
                share(&all, |a| trend(a, 0.05)),
                share(&all, |a| trend(a, 0.01)),
                share(&all, |a| a.change.is_some())
            ));
        }
        for by in [0.15, 0.25] {
            let all = run(&|i| if i >= count * 2 / 3 { 1.0 - by } else { 1.0 });
            rows.push(format!(
                "{count} days, down {:.0}% for good: change {:.0}, else called decreasing {:.0}",
                by * 100.0,
                share(&all, |a| a.change.is_some()),
                share(&all, |a| a.change.is_none()
                    && a.trend.as_ref().is_some_and(|t| t.direction == Direction::Decreasing))
            ));
        }
    }
    println!("{}", rows.join("\n"));
}
