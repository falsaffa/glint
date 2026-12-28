import { create } from '@bufbuild/protobuf';

import { GrainUnit, RelativeKind, TimeRangeSchema, TimeUnit, type TimeRange } from '../../gen/glint/v1/filter_pb';

export type Unit = 'day' | 'week' | 'month' | 'quarter' | 'year';
export const units: Unit[] = ['day', 'week', 'month', 'quarter', 'year'];
/** A unit that time can be grouped by. Periods have none finer than a day. */
export type Grain = 'second' | 'minute' | 'hour' | Unit;
export const grains: Grain[] = ['second', 'minute', 'hour', ...units];
export type RelativeKindName = 'last' | 'this' | 'previous';

/** One end of a period: a date such as 2026-01-01, or a time such as 2026-01-01T09:00:00. */
export interface Bound {
  value: string;
  inclusive: boolean;
}

/** A period of time, as the API describes one. */
export type TimeValue =
  | { kind: 'all' }
  | { kind: 'absolute'; from: Bound | null; to: Bound | null }
  | { kind: 'relative'; relative: RelativeKindName; count: number; unit: Unit };

const unitsByProto: Record<number, Unit> = {
  [TimeUnit.DAY]: 'day',
  [TimeUnit.WEEK]: 'week',
  [TimeUnit.MONTH]: 'month',
  [TimeUnit.QUARTER]: 'quarter',
  [TimeUnit.YEAR]: 'year',
};
const kindsByProto: Record<number, RelativeKindName> = {
  [RelativeKind.LAST]: 'last',
  [RelativeKind.THIS]: 'this',
  [RelativeKind.PREVIOUS]: 'previous',
};
const protoUnits = Object.fromEntries(Object.entries(unitsByProto).map(([k, v]) => [v, Number(k)])) as Record<
  Unit,
  TimeUnit
>;
const protoKinds = Object.fromEntries(Object.entries(kindsByProto).map(([k, v]) => [v, Number(k)])) as Record<
  RelativeKindName,
  RelativeKind
>;

const protoGrains: Record<Grain, GrainUnit> = {
  second: GrainUnit.SECOND,
  minute: GrainUnit.MINUTE,
  hour: GrainUnit.HOUR,
  day: GrainUnit.DAY,
  week: GrainUnit.WEEK,
  month: GrainUnit.MONTH,
  quarter: GrainUnit.QUARTER,
  year: GrainUnit.YEAR,
};

/** Reads a time grain's unit from the API. Null for none that Glint knows. */
export function grainFromProto(unit: GrainUnit | undefined): Grain | null {
  return grains.find((grain) => protoGrains[grain] === unit) ?? null;
}

export function grainToProto(grain: Grain): GrainUnit {
  return protoGrains[grain];
}

export const grainNames: Record<Grain, string> = {
  second: 'Second',
  minute: 'Minute',
  hour: 'Hour',
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
};

export function fromProto(range: TimeRange | undefined): TimeValue | null {
  switch (range?.range.case) {
    case 'allTime':
      return { kind: 'all' };
    case 'absolute': {
      const { from, to } = range.range.value;
      const bound = (b: typeof from) => (b ? { value: b.value, inclusive: b.inclusive } : null);
      return { kind: 'absolute', from: bound(from), to: bound(to) };
    }
    case 'relative': {
      const { kind, count, unit } = range.range.value;
      const relative = kindsByProto[kind];
      const u = unitsByProto[unit];
      return relative && u ? { kind: 'relative', relative, count, unit: u } : null;
    }
    default:
      return null;
  }
}

export function toProto(value: TimeValue): TimeRange {
  switch (value.kind) {
    case 'all':
      return create(TimeRangeSchema, { range: { case: 'allTime', value: {} } });
    case 'absolute':
      return create(TimeRangeSchema, {
        range: { case: 'absolute', value: { from: value.from ?? undefined, to: value.to ?? undefined } },
      });
    case 'relative':
      return create(TimeRangeSchema, {
        range: {
          case: 'relative',
          value: { kind: protoKinds[value.relative], count: value.count, unit: protoUnits[value.unit] },
        },
      });
  }
}

const plural = (count: number, unit: Unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const timePattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

/** Writes a date or time as written, with no time zone conversion: "Jan 1, 2026" or "Jan 1, 2026, 9:30 AM". */
function bound(value: string, withYear = true): string {
  const date = datePattern.exec(value);
  const time = timePattern.exec(value);
  const parts = date ?? time;
  if (!parts) {
    return value;
  }
  const [, y, m, d, hh = '0', mm = '0'] = parts;
  const at = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm)));
  const text = at.toLocaleString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(withYear && { year: 'numeric' }),
    ...(time && { hour: 'numeric', minute: '2-digit' }),
  });
  const zone = time?.[7];
  return zone ? `${text} ${zone === 'Z' ? 'UTC' : `UTC${zone}`}` : text;
}

/** The day before a date such as 2026-02-01. */
export function dayBefore(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! - 1)).toISOString().slice(0, 10);
}

/** The day after a date such as 2026-01-31. */
export function dayAfter(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
}

/** A period in words: "Last 30 days", "Jan 1 – Jan 31, 2026", or "Since Jan 1, 2026". */
export function describeTime(value: TimeValue): string {
  if (value.kind === 'all') {
    return 'All time';
  }
  if (value.kind === 'relative') {
    const { relative, count, unit } = value;
    if (relative === 'last') {
      return `Last ${plural(count, unit)}`;
    }
    if (unit === 'day') {
      return relative === 'this' ? 'Today' : 'Yesterday';
    }
    return `${relative === 'this' ? 'This' : 'Previous'} ${unit}`;
  }

  const { from, to } = value;
  const datesOnly = (!from || datePattern.test(from.value)) && (!to || datePattern.test(to.value));
  if (from?.inclusive && to && datesOnly) {
    // A day is the whole day, so "up to Feb 1" is "through Jan 31".
    const last = to.inclusive ? to.value : dayBefore(to.value);
    if (last === from.value) {
      return `On ${bound(from.value)}`;
    }
    if (last > from.value) {
      const sameYear = last.slice(0, 4) === from.value.slice(0, 4);
      return `${bound(from.value, !sameYear)} – ${bound(last)}`;
    }
  }
  const parts: string[] = [];
  if (from) {
    parts.push(`${from.inclusive ? 'Since' : 'After'} ${bound(from.value)}`);
  }
  if (to) {
    parts.push(`${to.inclusive ? 'through' : 'before'} ${bound(to.value)}`);
  }
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Writes a period for the page's address: all, last-30-day, this-month, or [2026-01-01,2026-02-01). */
export function encodeTime(value: TimeValue): string {
  switch (value.kind) {
    case 'all':
      return 'all';
    case 'relative':
      return value.relative === 'last' ? `last-${value.count}-${value.unit}` : `${value.relative}-${value.unit}`;
    case 'absolute':
      return `${value.from?.inclusive ? '[' : '('}${value.from?.value ?? ''},${value.to?.value ?? ''}${value.to?.inclusive ? ']' : ')'}`;
  }
}

const boundPattern = /^(?:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?)?$/;

/** Reads a period from the page's address. Null if it isn't one. */
export function decodeTime(text: string): TimeValue | null {
  if (text === 'all') {
    return { kind: 'all' };
  }
  const last = /^last-(\d{1,5})-(day|week|month|quarter|year)$/.exec(text);
  if (last && Number(last[1]) >= 1) {
    return { kind: 'relative', relative: 'last', count: Number(last[1]), unit: last[2] as Unit };
  }
  const current = /^(this|previous)-(day|week|month|quarter|year)$/.exec(text);
  if (current) {
    return { kind: 'relative', relative: current[1] as RelativeKindName, count: 0, unit: current[2] as Unit };
  }
  const absolute = /^([[(])([^,]*),([^,]*)([\])])$/.exec(text);
  if (absolute) {
    const [, open, from, to, close] = absolute;
    if (!boundPattern.test(from!) || !boundPattern.test(to!) || (!from && !to)) {
      return null;
    }
    return {
      kind: 'absolute',
      from: from ? { value: from, inclusive: open === '[' } : null,
      to: to ? { value: to, inclusive: close === ']' } : null,
    };
  }
  return null;
}

/** A name for a filter from its column: created_at and createdAt become "Created at". */
export function columnLabel(column: string): string {
  const words = column
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.\s]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Time';
}

/**
 * Converts positions counted in Unicode characters, as the server counts them,
 * into positions in a JavaScript string, which counts some characters twice.
 */
export function utf16Positions(text: string): (position: number) => number {
  const offsets = [0];
  let at = 0;
  for (const char of text) {
    at += char.length;
    offsets.push(at);
  }
  return (position) => offsets[Math.min(position, offsets.length - 1)]!;
}
