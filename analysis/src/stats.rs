//! The statistics behind an analysis: percentiles, a straight line by least
//! squares, and Student's t, which sets how wide a range is.

const LANCZOS: [f64; 6] = [
    76.180_091_729_471_46,
    -86.505_320_329_416_77,
    24.014_098_240_830_91,
    -1.231_739_572_450_155,
    0.001_208_650_973_866_179,
    -0.000_005_395_239_384_953,
];

/// The natural logarithm of the gamma function.
pub fn ln_gamma(x: f64) -> f64 {
    let mut y = x;
    let t = x + 5.5;
    let mut sum = 1.000_000_000_190_015;
    for c in LANCZOS {
        y += 1.0;
        sum += c / y;
    }
    (x + 0.5) * t.ln() - t + (2.506_628_274_631_000_5 * sum / x).ln()
}

/// The regularized incomplete beta function, by its continued fraction.
fn beta(a: f64, b: f64, x: f64) -> f64 {
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    let front = (ln_gamma(a + b) - ln_gamma(a) - ln_gamma(b) + a * x.ln() + b * (1.0 - x).ln()).exp();
    if x < (a + 1.0) / (a + b + 2.0) {
        front * beta_fraction(a, b, x) / a
    } else {
        1.0 - front * beta_fraction(b, a, 1.0 - x) / b
    }
}

fn beta_fraction(a: f64, b: f64, x: f64) -> f64 {
    let safe = |d: f64| if d.abs() < 1e-300 { 1e-300 } else { d };
    let mut c = 1.0;
    let mut d = 1.0 / safe(1.0 - (a + b) * x / (a + 1.0));
    let mut h = d;
    for i in 1..300 {
        let m = f64::from(i);
        let even = m * (b - m) * x / ((a - 1.0 + 2.0 * m) * (a + 2.0 * m));
        d = 1.0 / safe(1.0 + even * d);
        c = safe(1.0 + even / c);
        h *= d * c;
        let odd = -(a + m) * (a + b + m) * x / ((a + 2.0 * m) * (a + 1.0 + 2.0 * m));
        d = 1.0 / safe(1.0 + odd * d);
        c = safe(1.0 + odd / c);
        h *= d * c;
        if (d * c - 1.0).abs() < 1e-13 {
            break;
        }
    }
    h
}

/// How often chance alone gives a t at least this far from zero, either way.
pub fn t_chance(t: f64, df: f64) -> f64 {
    beta(df / 2.0, 0.5, df / (df + t * t))
}

/// The t that chance alone passes this often. The opposite of `t_chance`.
pub fn t_limit(chance: f64, df: f64) -> f64 {
    let (mut low, mut high) = (0.0, 1e4);
    for _ in 0..80 {
        let middle = (low + high) / 2.0;
        if t_chance(middle, df) > chance {
            low = middle;
        } else {
            high = middle;
        }
    }
    high
}

/// The value a share of the way through sorted values, between neighbors where it
/// falls between them. Postgres's percentile_cont does the same.
pub fn quantile(sorted: &[f64], share: f64) -> f64 {
    let at = share * (sorted.len() - 1) as f64;
    let below = at.floor() as usize;
    let above = (below + 1).min(sorted.len() - 1);
    sorted[below] + (sorted[above] - sorted[below]) * (at - below as f64)
}

pub fn average(values: &[f64]) -> f64 {
    values.iter().sum::<f64>() / values.len() as f64
}

/// A straight line through values, sloped or level, and how far they are from it.
pub struct Line {
    pub slope: f64,
    /// The average X, where the line passes through the average.
    pub middle: f64,
    average: f64,
    count: f64,
    /// How spread out X is: the sum of each one's squared distance from the middle. Zero for a level line.
    width: f64,
    /// How far values usually are from the line.
    pub spread: f64,
    /// How many values there are beyond those it takes to draw the line.
    pub df: f64,
    pub r_squared: Option<f64>,
}

impl Line {
    /// The average, as a level line.
    pub fn level(y: &[f64]) -> Line {
        let average = average(y);
        let df = y.len() as f64 - 1.0;
        let left: f64 = y.iter().map(|v| (v - average).powi(2)).sum();
        Line {
            slope: 0.0,
            middle: 0.0,
            average,
            count: y.len() as f64,
            width: 0.0,
            spread: (left / df.max(1.0)).sqrt(),
            df,
            r_squared: None,
        }
    }

    pub fn at(&self, x: f64) -> f64 {
        self.average + self.slope * (x - self.middle)
    }

    /// How uncertain one more value at X is, as a multiple of the spread. It's
    /// over 1, since the line itself is uncertain too, most of all at its ends.
    pub fn uncertainty(&self, x: f64) -> f64 {
        let away = if self.width > 0.0 { (x - self.middle).powi(2) / self.width } else { 0.0 };
        (1.0 + 1.0 / self.count + away).sqrt()
    }
}

/// The straight line that comes closest to the values, by least squares. None
/// with fewer than two places on X.
pub fn line(x: &[f64], y: &[f64]) -> Option<Line> {
    let (middle, average) = (average(x), average(y));
    let (mut width, mut together, mut height) = (0.0, 0.0, 0.0);
    for (x, y) in x.iter().zip(y) {
        let (x, y) = (x - middle, y - average);
        width += x * x;
        together += x * y;
        height += y * y;
    }
    if x.len() < 2 || x.iter().all(|v| *v == x[0]) {
        return None;
    }
    let slope = together / width;
    let left: f64 = x.iter().zip(y).map(|(x, y)| (y - average - slope * (x - middle)).powi(2)).sum();
    let df = x.len() as f64 - 2.0;
    Some(Line {
        slope,
        middle,
        average,
        count: x.len() as f64,
        width,
        spread: (left / df.max(1.0)).sqrt(),
        df,
        r_squared: (!y.iter().all(|v| *v == y[0])).then(|| (together * together / (width * height)).min(1.0)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn close(ours: f64, theirs: f64) {
        assert!((ours - theirs).abs() <= 1e-7 * theirs.abs().max(1e-6), "{ours} should be {theirs}");
    }

    #[test]
    fn distributions_match_scipy() {
        let reference: Value = serde_json::from_str(include_str!("../tests/reference.json")).unwrap();
        let cases = |name: &str| -> Vec<Vec<f64>> { serde_json::from_value(reference[name].clone()).unwrap() };
        for c in cases("t") {
            close(t_chance(c[0], c[1]), c[2]);
        }
        for c in cases("t_quantile") {
            close(t_limit(c[0], c[1]), c[2]);
        }
    }

    /// Speeds and stopping distances of 50 cars, which come with R.
    #[test]
    fn a_line_and_its_range_match_r() {
        let speed = [
            4, 4, 7, 7, 8, 9, 10, 10, 10, 11, 11, 12, 12, 12, 12, 13, 13, 13, 13, 14, 14, 14, 14, 15, 15, 15, 16, 16,
            17, 17, 17, 18, 18, 18, 18, 19, 19, 19, 20, 20, 20, 20, 20, 22, 23, 24, 24, 24, 24, 25,
        ]
        .map(f64::from);
        let distance = [
            2, 10, 4, 22, 16, 10, 18, 26, 34, 17, 28, 14, 20, 24, 28, 26, 34, 34, 46, 26, 36, 60, 80, 20, 26, 54, 32,
            40, 32, 40, 50, 42, 56, 76, 84, 36, 46, 68, 32, 48, 52, 56, 64, 66, 54, 70, 92, 93, 120, 85,
        ]
        .map(f64::from);
        let line = line(&speed, &distance).unwrap();
        let near = |ours: f64, theirs: f64| assert!((ours - theirs).abs() < 5e-5, "{ours} should be {theirs}");
        // summary(lm(dist ~ speed, cars))
        near(line.slope, 3.9324);
        near(line.at(0.0), -17.5791);
        near(line.r_squared.unwrap(), 0.6511);
        assert!((line.spread - 15.38).abs() < 5e-3 && line.df == 48.0);
        // predict(…, data.frame(speed = c(12, 19, 24)), interval = "prediction")
        for (x, fit, low, high) in [
            (12.0, 29.60981, -1.749529, 60.96915),
            (19.0, 57.13667, 25.761756, 88.51159),
            (24.0, 76.79872, 44.752478, 108.84496),
        ] {
            let reach = t_limit(0.05, line.df) * line.spread * line.uncertainty(x);
            near(line.at(x), fit);
            near(line.at(x) - reach, low);
            near(line.at(x) + reach, high);
        }
    }

    #[test]
    fn a_line_needs_two_places() {
        assert!(line(&[1.0], &[5.0]).is_none());
        assert!(line(&[3.0, 3.0, 3.0], &[5.0, 6.0, 7.0]).is_none());
        let two = line(&[1.0, 3.0], &[5.0, 9.0]).unwrap();
        assert_eq!((two.slope, two.at(2.0), two.r_squared, two.spread), (2.0, 7.0, Some(1.0), 0.0));
        assert_eq!(line(&[1.0, 2.0, 3.0], &[4.0, 4.0, 4.0]).unwrap().r_squared, None);
    }
}
