import { dayAfter, type TimeValue, type Unit } from './time';

/** A date such as 2026-12-25 as the parts Date.UTC takes, and back. */
const parse = (date: string) => date.split('-').map(Number) as [number, number, number];
const write = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);

/** The day a unit that holds today starts on, as the server counts it: weeks start on Monday. */
function startOf(unit: Unit, today: string): string {
  const [y, m, d] = parse(today);
  switch (unit) {
    case 'day':
      return today;
    case 'week': {
      const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      return write(y, m, d - ((weekday + 6) % 7));
    }
    case 'month':
      return write(y, m, 1);
    case 'quarter':
      return write(y, m - ((m - 1) % 3), 1);
    case 'year':
      return write(y, 1, 1);
  }
}

/** The day n units after a date. */
function after(date: string, unit: Unit, n: number): string {
  const [y, m, d] = parse(date);
  switch (unit) {
    case 'day':
      return write(y, m, d + n);
    case 'week':
      return write(y, m, d + 7 * n);
    case 'month':
      return write(y, m + n, d);
    case 'quarter':
      return write(y, m + 3 * n, d);
    case 'year':
      return write(y + n, m, d);
  }
}

/**
 * The days a relative period covers today, as fixed dates, so that a document
 * about a time can keep saying the same thing. "Last 30 days" on Dec 25 is
 * Nov 26 to Dec 25, whole days, and "This month" is the month's first day to
 * its last. Null for a period that isn't relative.
 */
export function fixedDates(value: TimeValue, today: string): TimeValue | null {
  if (value.kind !== 'relative') {
    return null;
  }
  const { relative, count, unit } = value;
  if (relative === 'last') {
    // Counted back from now, so today is the last of them.
    const from = dayAfter(after(today, unit, -count));
    return { kind: 'absolute', from: { value: from, inclusive: true }, to: { value: today, inclusive: true } };
  }
  const start = relative === 'this' ? startOf(unit, today) : after(startOf(unit, today), unit, -1);
  return {
    kind: 'absolute',
    from: { value: start, inclusive: true },
    to: { value: after(start, unit, 1), inclusive: false },
  };
}

/** Today's date where the person is, such as 2026-12-25. */
export function localToday(now = new Date()): string {
  return write(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
