//! Made-up charts, to measure how many values a range holds.

use serde_json::json;

use crate::request::Request;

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
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    /// Each value varies by itself.
    Ordinary,
    /// Busy Saturdays and quiet Sundays.
    Weekly,
    /// A good day is often followed by another.
    CarryOver,
    /// Now and then, a value is far from the rest.
    Spiky,
}

pub const KINDS: [Kind; 4] = [Kind::Ordinary, Kind::Weekly, Kind::CarryOver, Kind::Spiky];

const WEEK: [f64; 7] = [0.0, -0.02, -0.03, 0.0, 0.08, 0.15, -0.18];

/// Values that rise from 1,000 by a tenth over 100 steps, and vary by 12%.
pub fn values(chance: &mut Chance, kind: Kind, count: usize) -> Vec<f64> {
    let mut surprise = chance.bell();
    (0..count)
        .map(|i| {
            let (pattern, off) = match kind {
                Kind::Ordinary => (0.0, chance.bell()),
                Kind::Weekly => (WEEK[i % 7], chance.bell()),
                Kind::CarryOver => {
                    if i > 0 {
                        surprise = 0.5 * surprise + 0.75_f64.sqrt() * chance.bell();
                    }
                    (0.0, surprise)
                }
                Kind::Spiky => {
                    // Student's t with 4 degrees of freedom, scaled to a spread of 1.
                    let square: f64 = (0..4).map(|_| chance.bell().powi(2)).sum();
                    (0.0, chance.bell() / (square / 4.0).sqrt() / std::f64::consts::SQRT_2)
                }
            };
            1000.0 * (1.0 + i as f64 / 1000.0 + pattern + 0.12 * off)
        })
        .collect()
}

/// A line chart of the values, one for each step from 0.
pub fn request(values: &[f64], confidence: u32) -> Request {
    let rows: Vec<_> = values.iter().enumerate().map(|(i, v)| json!([i.to_string(), v.to_string()])).collect();
    serde_json::from_value(json!({
        "config": { "version": 1, "type": "series", "x": { "column": "at" }, "series": [{ "type": "line", "column": "sales" }] },
        "columns": [{ "name": "at" }, { "name": "sales" }],
        "rows": rows,
        "choices": { "confidence": confidence },
    }))
    .expect("a request that fits")
}

/// The share of charts whose next value is in the range made from the values before it.
pub fn holds(kind: Kind, count: usize, confidence: u32, charts: u32) -> f64 {
    let held = (0..charts).filter(|&seed| {
        let mut all = values(&mut Chance::new(seed), kind, count + 1);
        let next = all.pop().unwrap_or_default();
        let answer = crate::analysis::analyze(&request(&all, confidence));
        let (Some(trend), Some(range)) = (answer.trend, answer.range) else { return false };
        // The range reaches a little further where the next value is than in the middle.
        let n = count as f64;
        let wider = ((1.0 + 1.0 / n + ((n + 1.0) / 2.0).powi(2) / (n * (n * n - 1.0) / 12.0)) / (1.0 + 1.0 / n)).sqrt();
        (next - trend.end - trend.slope).abs() <= range.width * wider
    });
    held.count() as f64 / f64::from(charts)
}
