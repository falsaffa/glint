//! Made-up charts whose truth is known, to measure how often the analysis is right.

use serde_json::json;

use crate::dates::{self, DAY, HOUR};
use crate::request::Request;
use crate::timeline::Step;

/// Random numbers that are the same on every run.
pub struct Chance(u32);

impl Chance {
    pub fn new(seed: u32) -> Self {
        Chance(seed.wrapping_mul(2_654_435_761).wrapping_add(17))
    }
    /// From 0 to 1.
    pub fn even(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6D2B_79F5);
        let mut t = (self.0 ^ (self.0 >> 15)).wrapping_mul(1 | self.0);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
    /// From the bell curve.
    pub fn bell(&mut self) -> f64 {
        (-2.0 * (1.0 - self.even()).ln()).sqrt() * (2.0 * std::f64::consts::PI * self.even()).cos()
    }
    /// Spiky: Student's t with 4 degrees of freedom, scaled to a spread of 1.
    pub fn spiky(&mut self) -> f64 {
        let square: f64 = (0..4).map(|_| self.bell().powi(2)).sum();
        self.bell() / (square / 4.0).sqrt() / std::f64::consts::SQRT_2
    }
    /// How many things happen, when this many do on average.
    pub fn count(&mut self, average: f64) -> f64 {
        let (mut k, mut p) = (0.0, (-average).exp());
        let mut sum = p;
        let u = self.even();
        while u > sum && k < 1000.0 {
            k += 1.0;
            p *= average / k;
            sum += p;
        }
        k
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Noise {
    /// Varies by an amount. Each surprise carries over to the next by this much.
    Plain(f64),
    /// Varies by a percentage.
    Percentage(f64),
    Spiky,
    /// Counts of things, with this many on average.
    Count(f64),
    /// Each value is the one before it, moved at random.
    Wandering,
}

pub const DAILY: [f64; 7] = [0.0, -0.02, -0.03, 0.0, 0.08, 0.15, -0.18];

/// Where charts start: a Monday, the first of a month.
pub fn start() -> i64 {
    dates::days(2026, 6, 1) * DAY
}

/// Values around 1,000 that vary by 12%, with patterns where the step has them.
pub fn values(chance: &mut Chance, noise: Noise, step: Step, count: usize) -> Vec<f64> {
    let mut surprise = chance.bell();
    let mut wandering = 1000.0;
    (0..count)
        .map(|i| {
            let pattern = match step {
                Step::Day => DAILY[i % 7],
                Step::Hour => {
                    let hour = (i % 24) as f64;
                    0.5 * ((hour - 14.0) / 24.0 * 2.0 * std::f64::consts::PI).cos() + DAILY[i / 24 % 7]
                }
                Step::Month if count >= 36 => 0.15 * ((i % 12) as f64 / 6.0 * std::f64::consts::PI).sin(),
                _ => 0.0,
            };
            match noise {
                Noise::Plain(carry) => {
                    if i > 0 {
                        surprise = carry * surprise + (1.0 - carry * carry).sqrt() * chance.bell();
                    }
                    1000.0 * (1.0 + pattern + 0.12 * surprise)
                }
                Noise::Percentage(by) => 1000.0 * (pattern + by * chance.bell()).exp(),
                Noise::Spiky => 1000.0 * (1.0 + pattern + 0.12 * chance.spiky()),
                Noise::Count(average) => chance.count(average * (1.0 + pattern)),
                Noise::Wandering => {
                    wandering += 20.0 * chance.bell();
                    wandering
                }
            }
        })
        .collect()
}

/// A line chart of the values. Those that are None have no row.
pub fn request(step: Step, values: &[Option<f64>], confidence: u32) -> Request {
    let rows: Vec<_> = values
        .iter()
        .enumerate()
        .filter_map(|(i, value)| {
            let time = step.after(start(), i as i64);
            value.map(|v| json!([dates::write(time, step == Step::Hour).replace('T', " "), format!("{v:.4}")]))
        })
        .collect();
    // Weekly and monthly charts leave out their first value, which may be cut short.
    serde_json::from_value(json!({
        "config": { "version": 1, "type": "series", "x": { "column": "at" }, "series": [{ "type": "line", "column": "sales" }] },
        "columns": [{ "name": "at", "type": "timestamp" }, { "name": "sales", "type": "numeric" }],
        "rows": rows,
        "now": dates::write(step.after(start(), values.len() as i64) + HOUR, true),
        "choices": { "confidence": confidence },
    }))
    .expect("a request that fits")
}
