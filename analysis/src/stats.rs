//! General statistics: distributions, least squares, and a fit that outliers
//! barely move and that knows a good day is often followed by another.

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

/// How often chance alone gives an F at least this large.
pub fn f_chance(f: f64, df1: f64, df2: f64) -> f64 {
    if f <= 0.0 { 1.0 } else { beta(df2 / 2.0, df1 / 2.0, df2 / (df2 + df1 * f)) }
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

/// The value a share of the way through, between neighbors where it falls between them.
pub fn quantile(values: &[f64], share: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let at = share * (sorted.len() - 1) as f64;
    let below = at.floor() as usize;
    let above = (below + 1).min(sorted.len() - 1);
    sorted[below] + (sorted[above] - sorted[below]) * (at - below as f64)
}

pub fn median(values: &[f64]) -> f64 {
    quantile(values, 0.5)
}

/// One row of a design: only the columns that aren't zero, which are few.
pub type Row = Vec<(usize, f64)>;

pub fn dot(row: &Row, b: &[f64]) -> f64 {
    row.iter().map(|&(column, value)| value * b[column]).sum()
}

/// A square matrix, row by row.
#[derive(Clone)]
pub struct Square {
    pub size: usize,
    cells: Vec<f64>,
}

impl Square {
    pub fn new(size: usize) -> Self {
        Square { size, cells: vec![0.0; size * size] }
    }
    pub fn at(&self, row: usize, column: usize) -> f64 {
        self.cells[row * self.size + column]
    }
    pub fn add(&mut self, row: usize, column: usize, value: f64) {
        self.cells[row * self.size + column] += value;
    }

    /// Inverts a symmetric matrix in place. A column that repeats others says
    /// nothing, so it's zeroed, which leaves it out.
    pub fn invert(&mut self) {
        let n = self.size;
        let scale: Vec<f64> = (0..n).map(|i| self.at(i, i).abs()).collect();
        let mut dropped = vec![false; n];
        for k in 0..n {
            let pivot = self.at(k, k);
            if pivot.abs() <= 1e-10 * scale[k] || pivot == 0.0 {
                dropped[k] = true;
                continue;
            }
            for i in 0..n {
                if i == k || dropped[i] {
                    continue;
                }
                let factor = self.at(i, k) / pivot;
                if factor == 0.0 {
                    continue;
                }
                for j in 0..n {
                    if j != k {
                        self.cells[i * n + j] -= factor * self.cells[k * n + j];
                    }
                }
                self.cells[i * n + k] = -factor;
            }
            for j in 0..n {
                if j != k {
                    self.cells[k * n + j] /= pivot;
                }
            }
            self.cells[k * n + k] = 1.0 / pivot;
        }
        for k in (0..n).filter(|&k| dropped[k]) {
            for i in 0..n {
                self.cells[i * n + k] = 0.0;
                self.cells[k * n + i] = 0.0;
            }
        }
    }

    /// The value of x' M y.
    pub fn between(&self, x: &Row, y: &Row) -> f64 {
        x.iter().map(|&(i, a)| y.iter().map(|&(j, b)| a * b * self.at(i, j)).sum::<f64>()).sum()
    }
}

/// Least squares, with a weight for each row if given. Returns the
/// coefficients, and the matrix that their uncertainty comes from.
pub fn least_squares(rows: &[Row], y: &[f64], weights: Option<&[f64]>, size: usize) -> (Vec<f64>, Square) {
    let mut matrix = Square::new(size);
    let mut right = vec![0.0; size];
    for (i, row) in rows.iter().enumerate() {
        let weight = weights.map_or(1.0, |w| w[i]);
        if weight == 0.0 {
            continue;
        }
        for &(a, left) in row {
            right[a] += weight * left * y[i];
            for &(b, value) in row {
                matrix.add(a, b, weight * left * value);
            }
        }
    }
    matrix.invert();
    let b = (0..size).map(|i| (0..size).map(|j| matrix.at(i, j) * right[j]).sum()).collect();
    (b, matrix)
}

/// Weighted least squares that gives values far from the fit little weight or
/// none: Huber's weights first, then Tukey's bisquare. Returns what's left of
/// each value, and how far values usually are from the fit.
pub fn robust(rows: &[Row], y: &[f64], size: usize, least: f64) -> (Vec<f64>, f64) {
    let mut weights: Option<Vec<f64>> = None;
    let mut left = vec![];
    let mut scale = f64::INFINITY;
    for round in 0..40 {
        let (b, _) = least_squares(rows, y, weights.as_deref(), size);
        left = rows.iter().zip(y).map(|(row, value)| value - dot(row, &b)).collect::<Vec<f64>>();
        let mut far: Vec<f64> = left.iter().map(|e| e.abs()).collect();
        far.sort_by(f64::total_cmp);
        // A fit passes through about as many values as it has coefficients.
        let next = (median(&far[(size - 1).min(far.len() - 1)..]) / 0.6745).max(least);
        weights = Some(
            left.iter()
                .map(|e| {
                    let u = e.abs() / next;
                    if round < 8 {
                        if u < 1.345 { 1.0 } else { 1.345 / u }
                    } else if u < 4.685 {
                        (1.0 - (u / 4.685).powi(2)).powi(2)
                    } else {
                        0.0
                    }
                })
                .collect(),
        );
        let settled = round > 9 && (next - scale).abs() < 1e-6 * next;
        scale = next;
        if settled {
            break;
        }
    }
    (left, scale)
}

pub struct Fit {
    pub b: Vec<f64>,
    /// Times `variance`, how uncertain the coefficients are.
    pub uncertainty: Square,
    pub variance: f64,
    /// How much of one value's surprise carries over to the next, from 0 to 1.
    pub carry: f64,
    /// How far a value usually is from what the fit expects.
    pub spread: f64,
    pub df: f64,
    /// What the fit doesn't explain of each value.
    pub left: Vec<f64>,
    /// How well it fits, to compare fits of the same values.
    pub likelihood: f64,
}

/// Fits the values. Outliers are pulled in, so they barely count, and carry-over
/// is allowed for. `slots` says when each value is, counted in steps, in order.
pub fn fit(rows: &[Row], y: &[f64], slots: &[i64], size: usize, least: f64) -> Fit {
    let (left, scale) = robust(rows, y, size, least);
    let far = 3.0 * scale;
    let tame: Vec<f64> = y.iter().zip(&left).map(|(value, e)| value - e + e.clamp(-far, far)).collect();
    let (b, _) = least_squares(rows, &tame, None, size);
    let e: Vec<f64> = rows.iter().zip(&tame).map(|(row, value)| value - dot(row, &b)).collect();
    let (n, p) = (y.len() as f64, size as f64);

    let mut together = 0.0;
    let mut pairs = 0.0;
    for i in 1..e.len() {
        if slots[i] - slots[i - 1] == 1 {
            together += e[i] * e[i - 1];
            pairs += 1.0;
        }
    }
    let square = e.iter().map(|v| v * v).sum::<f64>();
    let raw = if pairs > 0.0 && square > 0.0 { together / pairs * n / square } else { 0.0 };
    // A fit follows its values a little, which hides some of the carry-over. This puts it back.
    let carry = (raw + (p + (p + 2.0) * raw) / n).clamp(0.0, 0.95);
    let fitted = with_carry(rows, &tame, slots, size, carry);
    let floor = least * least;
    let variance = fitted.2.max(floor);
    Fit {
        left: rows.iter().zip(y).map(|(row, value)| value - dot(row, &fitted.0)).collect(),
        b: fitted.0,
        uncertainty: fitted.1,
        variance,
        carry,
        spread: (variance / (1.0 - carry * carry)).sqrt(),
        df: (n - p).max(1.0),
        likelihood: -n / 2.0 * variance.ln() + fitted.3,
    }
}

/// Least squares when each value's surprise partly carries over to the next
/// (Prais and Winsten). Across a gap of several steps, less carries over.
pub fn with_carry(rows: &[Row], y: &[f64], slots: &[i64], size: usize, carry: f64) -> (Vec<f64>, Square, f64, f64) {
    let mut own_rows: Vec<Row> = Vec::with_capacity(rows.len());
    let mut own_y = Vec::with_capacity(y.len());
    let mut volume = 0.0;
    for i in 0..rows.len() {
        let kept = if i == 0 || carry == 0.0 { 0.0 } else { carry.powi((slots[i] - slots[i - 1]).min(10_000) as i32) };
        let shrink = ((1.0 - carry * carry) / (1.0 - kept * kept)).sqrt();
        volume += shrink.ln();
        if kept == 0.0 {
            own_rows.push(rows[i].iter().map(|&(c, v)| (c, v * shrink)).collect());
            own_y.push(y[i] * shrink);
            continue;
        }
        let mut row: Row = rows[i].iter().map(|&(c, v)| (c, v * shrink)).collect();
        for &(column, value) in &rows[i - 1] {
            let less = value * kept * shrink;
            match row.iter_mut().find(|(c, _)| *c == column) {
                Some(cell) => cell.1 -= less,
                None => row.push((column, -less)),
            }
        }
        own_rows.push(row);
        own_y.push((y[i] - kept * y[i - 1]) * shrink);
    }
    let (b, uncertainty) = least_squares(&own_rows, &own_y, None, size);
    let square: f64 = own_rows.iter().zip(&own_y).map(|(row, value)| (value - dot(row, &b)).powi(2)).sum();
    let variance = square / (y.len() as f64 - size as f64).max(1.0);
    (b, uncertainty, variance, volume)
}

/// How often chance alone would make these coefficients differ this much.
pub fn together_chance(fit: &Fit, columns: &[usize]) -> f64 {
    let k = columns.len();
    let mut part = Square::new(k);
    for i in 0..k {
        for j in 0..k {
            part.add(i, j, fit.uncertainty.at(columns[i], columns[j]));
        }
    }
    part.invert();
    let row: Row = columns.iter().enumerate().map(|(i, &c)| (i, fit.b[c])).collect();
    f_chance(part.between(&row, &row) / k as f64 / fit.variance, k as f64, fit.df)
}

/// How spread out values are, and how often extreme ones come: a low `df`
/// means spiky data, whose range must be wider.
#[derive(Clone, Copy, Debug)]
pub struct Tails {
    pub scale: f64,
    pub df: f64,
}

/// Values that are no spikier than usual.
const PLAIN: f64 = 200.0;

/// Finds the Student's t that suits what's left of the values. It's called
/// spiky only when that clearly fits better. `used` is how many coefficients
/// the fit had.
pub fn tails(left: &[f64], used: usize, least: f64) -> Tails {
    let n = left.len() as f64;
    let adjust = (n / (n - used as f64).max(1.0)).sqrt();
    let plain = (left.iter().map(|e| e * e).sum::<f64>() / n).sqrt().max(least);
    let mut best = Tails { scale: plain, df: PLAIN };
    let mut best_likelihood = -n * plain.ln() - n / 2.0 - n * 0.5 * (2.0 * std::f64::consts::PI).ln() + 1.5;
    let start = (median(&left.iter().map(|e| e.abs()).collect::<Vec<_>>()) / 0.6745).max(least);
    for df in [3.0, 4.0, 5.0, 7.0, 10.0, 15.0, 30.0] {
        let mut scale = start;
        for _ in 0..30 {
            let sum: f64 = left.iter().map(|e| (df + 1.0) * e * e / (df + e * e / (scale * scale))).sum();
            scale = (sum / n).sqrt().max(least);
        }
        let shape =
            ln_gamma((df + 1.0) / 2.0) - ln_gamma(df / 2.0) - 0.5 * (df * std::f64::consts::PI).ln() - scale.ln();
        let likelihood =
            n * shape - (df + 1.0) / 2.0 * left.iter().map(|e| (e * e / (df * scale * scale)).ln_1p()).sum::<f64>();
        if likelihood > best_likelihood {
            best_likelihood = likelihood;
            best = Tails { scale, df };
        }
    }
    Tails { scale: best.scale * adjust, df: best.df }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn reference() -> Value {
        serde_json::from_str(include_str!("../tests/reference.json")).unwrap()
    }
    fn numbers(value: &Value) -> Vec<f64> {
        value.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect()
    }
    fn close(ours: f64, theirs: f64) {
        assert!((ours - theirs).abs() <= 1e-7 * theirs.abs().max(1e-6), "{ours} should be {theirs}");
    }
    fn design(n: usize) -> Vec<Row> {
        (0..n)
            .map(|t| {
                let mut row = vec![(0, 1.0), (1, (t as f64 - (n as f64 - 1.0) / 2.0) / n as f64)];
                if t % 7 > 0 {
                    row.push((1 + t % 7, 1.0));
                }
                row
            })
            .collect()
    }

    #[test]
    fn distributions_match_scipy() {
        let r = reference();
        for case in r["t"].as_array().unwrap() {
            let c = numbers(case);
            close(t_chance(c[0], c[1]), c[2]);
        }
        for case in r["f"].as_array().unwrap() {
            let c = numbers(case);
            close(f_chance(c[0], c[1], c[2]), c[3]);
        }
        for case in r["t_quantile"].as_array().unwrap() {
            let c = numbers(case);
            close(t_limit(c[0], c[1]), c[2]);
        }
    }

    #[test]
    fn fits_match_statsmodels() {
        let r = reference();
        let y = numbers(&r["y"]);
        let rows = design(60);
        let slots: Vec<i64> = (0..60).collect();
        let check = |rows: &[Row], y: &[f64], slots: &[i64], carry: f64, theirs: &Value| {
            let (b, uncertainty, variance, _) = with_carry(rows, y, slots, 8, carry);
            for (i, (value, error)) in numbers(&theirs["b"]).iter().zip(numbers(&theirs["se"])).enumerate() {
                close(b[i], *value);
                close((variance * uncertainty.at(i, i)).sqrt(), error);
            }
        };
        check(&rows, &y, &slots, 0.0, &r["ols"]);
        check(&rows, &y, &slots, 0.4, &r["gls"]);
        let kept: Vec<usize> = (0..60).filter(|i| ![5, 6, 30].contains(i)).collect();
        check(
            &kept.iter().map(|&i| rows[i].clone()).collect::<Vec<_>>(),
            &kept.iter().map(|&i| y[i]).collect::<Vec<_>>(),
            &kept.iter().map(|&i| i as i64).collect::<Vec<_>>(),
            0.4,
            &r["gls_gaps"],
        );
    }

    #[test]
    fn tests_match_statsmodels() {
        let r = reference();
        let y = numbers(&r["y"]);
        let (b, uncertainty, variance, _) = with_carry(&design(60), &y, &(0..60).collect::<Vec<_>>(), 8, 0.0);
        let fit = Fit { b, uncertainty, variance, carry: 0.0, spread: 0.0, df: 52.0, left: vec![], likelihood: 0.0 };
        close(
            t_chance(fit.b[1] / (variance * fit.uncertainty.at(1, 1)).sqrt(), 52.0),
            r["ols"]["slope_p"].as_f64().unwrap(),
        );
        close(together_chance(&fit, &[2, 3, 4, 5, 6, 7]), r["ols"]["week_p"].as_f64().unwrap());
    }

    #[test]
    fn one_extreme_value_barely_moves_the_fit() {
        let rows = design(60);
        let slots: Vec<i64> = (0..60).collect();
        let mut y: Vec<f64> = (0..60).map(|t| 100.0 + f64::from(t) + f64::from((t * 37) % 11)).collect();
        let before = fit(&rows, &y, &slots, 8, 1e-9).b[1];
        y[59] = 5000.0;
        assert!((fit(&rows, &y, &slots, 8, 1e-9).b[1] - before).abs() < 5.0);
    }

    #[test]
    fn a_column_that_repeats_another_is_left_out() {
        let rows: Vec<Row> = (0..10).map(|i| vec![(0, 1.0), (1, 1.0), (2, f64::from(i))]).collect();
        let y: Vec<f64> = (0..10).map(|i| 3.0 + 2.0 * f64::from(i)).collect();
        let (b, _) = least_squares(&rows, &y, None, 3);
        close(b[0] + b[1], 3.0);
        close(b[2], 2.0);
    }
}
