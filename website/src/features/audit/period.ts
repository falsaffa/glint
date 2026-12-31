import type { Bound, TimeValue, Unit } from '../filters/time';

/** The next midnight, when a bound is a whole day. */
function dayAfterStart(day: Date) {
  const next = new Date(day);
  next.setDate(next.getDate() + 1);
  return next;
}

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
/** A date is its first moment here, where JavaScript would take it as UTC's. */
const start = ({ value }: Bound) => new Date(isDate(value) ? `${value}T00:00:00` : value);

/**
 * Moves a date by months, keeping its day and time. In a month without that
 * day, it's the last one, as in filters: 3 months before December 31 is
 * September 30, where setMonth alone gives October 1.
 */
function addMonths(date: Date, count: number) {
  const month = date.getMonth() + count;
  // Day 0 of a month is the last day of the one before.
  const last = new Date(date.getFullYear(), month + 1, 0).getDate();
  date.setMonth(month, Math.min(date.getDate(), last));
}

function add(to: Date, count: number, unit: Unit) {
  const date = new Date(to);
  switch (unit) {
    case 'day':
      date.setDate(date.getDate() + count);
      break;
    case 'week':
      date.setDate(date.getDate() + 7 * count);
      break;
    case 'month':
      addMonths(date, count);
      break;
    case 'quarter':
      addMonths(date, 3 * count);
      break;
    case 'year':
      addMonths(date, 12 * count);
      break;
  }
  return date;
}

/** The first moment of the day, week, month, quarter, or year that a time is in. Weeks start on Monday, as in filters. */
function startOf(unit: Unit, now: Date) {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  switch (unit) {
    case 'day':
      return new Date(year, month, day);
    case 'week':
      return new Date(year, month, day - ((now.getDay() + 6) % 7));
    case 'month':
      return new Date(year, month, 1);
    case 'quarter':
      return new Date(year, month - (month % 3), 1);
    case 'year':
      return new Date(year, 0, 1);
  }
}

/**
 * The moments a period covers, from the first up to but not including the
 * other, in the time zone of whoever is looking. Null is no limit.
 */
export function momentsOf(period: TimeValue, now: Date): { from: Date | null; to: Date | null } {
  switch (period.kind) {
    case 'all':
      return { from: null, to: null };
    case 'relative': {
      const { relative, count, unit } = period;
      if (relative === 'last') {
        return { from: add(now, -count, unit), to: null };
      }
      const from = add(startOf(unit, now), relative === 'this' ? 0 : -1, unit);
      return { from, to: add(from, 1, unit) };
    }
    case 'absolute': {
      const { from, to } = period;
      // "After" a day is from the next one, and "through" a day has all of it.
      const past = (bound: Bound) => (isDate(bound.value) ? dayAfterStart(start(bound)) : new Date(start(bound).getTime() + 1));
      return {
        from: from && (from.inclusive ? start(from) : past(from)),
        to: to && (to.inclusive ? past(to) : start(to)),
      };
    }
  }
}
