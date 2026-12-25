import { create } from '@bufbuild/protobuf';

import {
  AnyValueSchema,
  BoolValueSchema,
  FilterKind,
  NumberRangeSchema,
  TextValuesSchema,
  TimeGrainSchema,
  type FilterTarget,
  type FilterValue,
} from '../../gen/glint/v1/filter_pb';
import {
  decodeTime,
  describeTime,
  encodeTime,
  fromProto,
  grainFromProto,
  grainNames,
  grains,
  grainToProto,
  toProto,
  type Grain,
  type TimeValue,
} from './time';

/**
 * What a filter's conditions hold, which says what values it takes. A grain
 * isn't a condition: it's the unit that the SQL groups time by, as in
 * date_trunc('month', created_at), found and changed as a filter is.
 */
export type Kind = 'date' | 'text' | 'number' | 'boolean' | 'grain';

export const kindNames: Record<Kind, string> = {
  date: 'Date',
  text: 'Text',
  number: 'Number',
  boolean: 'True/false',
  grain: 'Time grain',
};

/** What a filter of each kind is called. A time grain isn't called a filter. */
export const filterNames: Record<Kind, string> = {
  date: 'Date filter',
  text: 'Text filter',
  number: 'Number filter',
  boolean: 'True/false filter',
  grain: 'Time grain',
};

/** The units that every one of a filter's time grains can be given. */
export function commonGrains(targets: { grains: Grain[] }[]): Grain[] {
  return grains.filter((grain) => targets.every((target) => target.grains.includes(grain)));
}

/** What a time grain is named until someone names it. */
export const grainName = 'Group by';

/** One end of a number range: a number as written, such as 9.99. */
export interface NumberBound {
  value: string;
  inclusive: boolean;
}

/**
 * A value for a filter, in place of what its SQL says. Any means no condition
 * at all; for dates, that's the period "All time".
 */
export type FilterChoice =
  | { kind: 'date'; time: TimeValue }
  | { kind: 'text'; values: string[]; negated: boolean }
  | { kind: 'number'; from: NumberBound | null; to: NumberBound | null }
  | { kind: 'boolean'; value: boolean; orEmpty?: boolean }
  | { kind: 'grain'; unit: Grain }
  | { kind: 'any' };

const kindsByProto: Record<number, Kind> = {
  [FilterKind.UNSPECIFIED]: 'date',
  [FilterKind.DATE]: 'date',
  [FilterKind.TEXT]: 'text',
  [FilterKind.NUMBER]: 'number',
  [FilterKind.BOOLEAN]: 'boolean',
  [FilterKind.TIME_GRAIN]: 'grain',
};

export function kindFromProto(kind: FilterKind): Kind {
  return kindsByProto[kind] ?? 'date';
}

export function kindToProto(kind: Kind): FilterKind {
  return {
    date: FilterKind.DATE,
    text: FilterKind.TEXT,
    number: FilterKind.NUMBER,
    boolean: FilterKind.BOOLEAN,
    grain: FilterKind.TIME_GRAIN,
  }[kind];
}

/** Whether a value can be a filter's of this kind. Time is always grouped by something, so a grain has no any. */
export function fits(choice: FilterChoice, kind: Kind): boolean {
  return choice.kind === kind || (choice.kind === 'any' && kind !== 'date' && kind !== 'grain');
}

/** The value for the API, as FilterValue and ChartFilterValue both hold it. */
export function choiceToProto(choice: FilterChoice): FilterValue['value'] {
  switch (choice.kind) {
    case 'date':
      return { case: 'time', value: toProto(choice.time) };
    case 'text':
      return { case: 'text', value: create(TextValuesSchema, { values: choice.values, negated: choice.negated }) };
    case 'number':
      return {
        case: 'number',
        value: create(NumberRangeSchema, { from: choice.from ?? undefined, to: choice.to ?? undefined }),
      };
    case 'boolean':
      return { case: 'boolean', value: create(BoolValueSchema, { value: choice.value }) };
    case 'grain':
      return { case: 'grain', value: create(TimeGrainSchema, { unit: grainToProto(choice.unit) }) };
    case 'any':
      return { case: 'any', value: create(AnyValueSchema) };
  }
}

/** Reads a value from the API. Null if it has none Glint knows. */
export function choiceFromProto(value: FilterValue['value']): FilterChoice | null {
  switch (value.case) {
    case 'time': {
      const time = fromProto(value.value);
      return time ? { kind: 'date', time } : null;
    }
    case 'text':
      return { kind: 'text', values: [...value.value.values], negated: value.value.negated };
    case 'number': {
      const bound = (b?: NumberBound) => (b ? { value: b.value, inclusive: b.inclusive } : null);
      return { kind: 'number', from: bound(value.value.from), to: bound(value.value.to) };
    }
    case 'boolean':
      return { kind: 'boolean', value: value.value.value };
    case 'grain': {
      const unit = grainFromProto(value.value.unit);
      return unit ? { kind: 'grain', unit } : null;
    }
    case 'any':
      return { kind: 'any' };
    default:
      return null;
  }
}

/** What a target's SQL says now, as a value. Null if Glint can't put it into words. */
export function writtenChoice(target: FilterTarget): FilterChoice | null {
  switch (kindFromProto(target.kind)) {
    case 'date': {
      const time = fromProto(target.written);
      return time ? { kind: 'date', time } : null;
    }
    case 'text':
      return target.writtenText
        ? { kind: 'text', values: [...target.writtenText.values], negated: target.writtenText.negated }
        : null;
    case 'number': {
      const r = target.writtenNumber;
      const bound = (b?: NumberBound) => (b ? { value: b.value, inclusive: b.inclusive } : null);
      return r ? { kind: 'number', from: bound(r.from), to: bound(r.to) } : null;
    }
    case 'boolean': {
      const b = target.writtenBoolean;
      return b ? { kind: 'boolean', value: b.value, orEmpty: b.orEmpty } : null;
    }
    case 'grain': {
      const unit = grainFromProto(target.writtenGrain?.unit);
      return unit ? { kind: 'grain', unit } : null;
    }
  }
}

/** Whether a number range is a single number. */
export function isEquals({ from, to }: { from: NumberBound | null; to: NumberBound | null }): boolean {
  return !!from && !!to && from.inclusive && to.inclusive && from.value === to.value;
}

/** Puts a value into words, for a filter's button: "Last 30 days", "paid, sent", "≥ 10". */
export function describeChoice(choice: FilterChoice): string {
  switch (choice.kind) {
    case 'date':
      return describeTime(choice.time);
    case 'any':
      return 'Any';
    case 'boolean':
      return (choice.value ? 'True' : 'False') + (choice.orEmpty ? ' or empty' : '');
    case 'grain':
      return grainNames[choice.unit];
    case 'text': {
      const shown = choice.values.slice(0, 3).join(', ');
      const more = choice.values.length > 3 ? ` +${choice.values.length - 3}` : '';
      return `${choice.negated ? 'Not ' : ''}${shown}${more}`;
    }
    case 'number': {
      const { from, to } = choice;
      if (isEquals(choice)) {
        return `= ${from!.value}`;
      }
      if (from && to && from.inclusive && to.inclusive) {
        return `${from.value} to ${to.value}`;
      }
      const parts = [
        from ? `${from.inclusive ? '≥' : '>'} ${from.value}` : '',
        to ? `${to.inclusive ? '≤' : '<'} ${to.value}` : '',
      ];
      return parts.filter(Boolean).join(' and ');
    }
  }
}

/** A number as people write it: 12, -3.5, .5, or 1e6. The server reads the same. */
export const numberPattern = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Writes a value for the page's address. Periods are as encodeTime writes
 * them; the rest are any, true, false, by-month, in:["a","b"], not-in:["a"],
 * and n:[5,10] with ( or ) for an end that isn't included.
 */
export function encodeChoice(choice: FilterChoice): string {
  switch (choice.kind) {
    case 'date':
      return encodeTime(choice.time);
    case 'any':
      return 'any';
    case 'boolean':
      return String(choice.value);
    case 'grain':
      return `by-${choice.unit}`;
    case 'text':
      return `${choice.negated ? 'not-in' : 'in'}:${JSON.stringify(choice.values)}`;
    case 'number': {
      const { from, to } = choice;
      return `n:${from?.inclusive ? '[' : '('}${from?.value ?? ''},${to?.value ?? ''}${to?.inclusive ? ']' : ')'}`;
    }
  }
}

/** Reads a value from the page's address. Null if it isn't one. */
export function decodeChoice(text: string): FilterChoice | null {
  if (text === 'any') {
    return { kind: 'any' };
  }
  if (text === 'true' || text === 'false') {
    return { kind: 'boolean', value: text === 'true' };
  }
  if (text.startsWith('by-')) {
    const unit = grains.find((g) => g === text.slice(3));
    return unit ? { kind: 'grain', unit } : null;
  }
  const list = /^(in|not-in):(.*)$/s.exec(text);
  if (list) {
    try {
      const values: unknown = JSON.parse(list[2]!);
      if (Array.isArray(values) && values.length > 0 && values.every((v) => typeof v === 'string')) {
        return { kind: 'text', values: values as string[], negated: list[1] === 'not-in' };
      }
    } catch {
      // Not a list.
    }
    return null;
  }
  const range = /^n:([[(])([^,]*),([^,]*)([\])])$/.exec(text);
  if (range) {
    const [, open, from, to, close] = range;
    if ((!from && !to) || (from && !numberPattern.test(from)) || (to && !numberPattern.test(to))) {
      return null;
    }
    return {
      kind: 'number',
      from: from ? { value: from, inclusive: open === '[' } : null,
      to: to ? { value: to, inclusive: close === ']' } : null,
    };
  }
  const time = decodeTime(text);
  return time ? { kind: 'date', time } : null;
}
