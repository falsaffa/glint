//! Dates and times as databases print them. As on charts, a time stands for the
//! clock time shown, so its offset is left out.

pub const HOUR: i64 = 3_600_000;
pub const DAY: i64 = 24 * HOUR;

/// Days since 1970-01-01.
fn days(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let of_era = y - era * 400;
    let of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year - 719_468
}

/// The year, month, and day of a number of days since 1970-01-01.
pub fn date(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let of_era = z.rem_euclid(146_097);
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let shifted = (5 * of_year + 2) / 153;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let y = year + era * 400 + i64::from(month <= 2);
    (y, month, of_year - (153 * shifted + 2) / 5 + 1)
}

/// The time some months after another.
pub fn months_after(time: i64, months: i64) -> i64 {
    let (year, month, day) = date(time.div_euclid(DAY));
    let months = year * 12 + month - 1 + months;
    days(months.div_euclid(12), months.rem_euclid(12) + 1, day) * DAY + time.rem_euclid(DAY)
}

/// Reads a date or timestamp as milliseconds since 1970, or nothing if it isn't one.
pub fn parse(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let dash = bytes.iter().position(|b| *b == b'-')?;
    if !(4..=6).contains(&dash) {
        return None;
    }
    let number = |from: usize, to: usize| -> Option<i64> {
        let part = bytes.get(from..to)?;
        if part.is_empty() || !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    let is = |at: usize, wanted: u8| bytes.get(at) == Some(&wanted);
    let (year, month, day) = (number(0, dash)?, number(dash + 1, dash + 3)?, number(dash + 4, dash + 6)?);
    if !is(dash + 3, b'-') || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut time = days(year, month, day) * DAY;
    let mut at = dash + 6;
    if is(at, b' ') || is(at, b'T') {
        if !is(at + 3, b':') {
            return None;
        }
        time += number(at + 1, at + 3)? * HOUR + number(at + 4, at + 6)? * 60_000;
        at += 6;
        if is(at, b':') {
            time += number(at + 1, at + 3)? * 1000;
            at += 3;
            if is(at, b'.') {
                let end = bytes[at + 1..].iter().position(|b| !b.is_ascii_digit()).map_or(bytes.len(), |n| at + 1 + n);
                number(at + 1, end)?;
                time += (format!("0.{}", &text[at + 1..end]).parse::<f64>().ok()? * 1000.0) as i64;
                at = end;
            }
        }
    }
    // What's left can only be an offset, such as +02 or Z.
    let rest = &bytes[at..];
    let offset = rest.is_empty()
        || rest == b"Z"
        || (matches!(rest[0], b'+' | b'-')
            && rest.len() > 2
            && rest[1..].iter().all(|b| b.is_ascii_digit() || *b == b':'));
    offset.then_some(time)
}

/// Writes a time as "2026-12-01", or "2026-12-01T14:00" with its hour.
pub fn write(time: i64, with_hour: bool) -> String {
    let (year, month, day) = date(time.div_euclid(DAY));
    let date = format!("{year:04}-{month:02}-{day:02}");
    if !with_hour {
        return date;
    }
    let minutes = time.rem_euclid(DAY) / 60_000;
    format!("{date}T{:02}:{:02}", minutes / 60, minutes % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_days_from_1970() {
        // As Postgres does, with '2026-12-25'::date - '1970-01-01'::date.
        for (date, count) in [((1970, 1, 1), 0), ((1969, 12, 31), -1), ((2000, 3, 1), 11_017), ((2026, 12, 25), 20_812)]
        {
            assert_eq!(days(date.0, date.1, date.2), count);
        }
    }

    #[test]
    fn dates_go_there_and_back() {
        for day in (-800_000..800_000).step_by(37) {
            let (y, m, d) = date(day);
            assert_eq!(days(y, m, d), day);
        }
        let start = parse("2026-11-01 14:00").unwrap();
        assert_eq!(write(start, true), "2026-11-01T14:00");
        assert_eq!(write(months_after(start, 3), true), "2027-02-01T14:00");
        assert_eq!(write(months_after(start, -11), false), "2025-12-01");
    }

    #[test]
    fn reads_what_postgres_prints() {
        let day = days(2026, 3, 1) * DAY;
        assert_eq!(parse("2026-03-01"), Some(day));
        assert_eq!(parse("2026-03-01 14:30:00+02"), Some(day + 14 * HOUR + 30 * 60_000));
        assert_eq!(parse("2026-03-01 14:30:00.25-03:30"), Some(day + 14 * HOUR + 30 * 60_000 + 250));
        assert_eq!(parse("2026-03-01T14:30"), Some(day + 14 * HOUR + 30 * 60_000));
        for bad in ["", "infinity", "2026", "2026-13-01", "2026-03-01 x", "0044-03-15 BC", "12-03-2026", "é026-01-01"]
        {
            assert_eq!(parse(bad), None, "{bad}");
        }
    }
}
