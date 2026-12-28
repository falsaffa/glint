/*
 * A MongoDB pipeline's steps, as the strip above the query shows them. The
 * server reads them from the query, with what each does and the fields that
 * come out of it. The forms here write a step back as JSON, which goes into
 * the query's text: the query is the only place a step is kept.
 */

import type { ReadStepsResponse, StepFields } from '../../gen/glint/v1/query_pb';
import { utf16Positions } from '../filters/time';

export interface Field {
  name: string;
  /** date, string, number, bool, another BSON type, or empty when Glint can't tell. */
  type: string;
}

/** The fields at a step, or null when Glint can't tell what they are. */
export type Fields = Field[] | null;

export interface GroupKey {
  /** Its key in _id, or empty when _id is the field itself. */
  name: string;
  field: string;
  /** A date's unit, or empty. */
  unit: string;
  /** The time zone a date is grouped in, as written. Empty for the connection's. */
  timeZone: string;
}

export type GroupOp = 'count' | 'sum' | 'avg' | 'min' | 'max';

export interface GroupValue {
  name: string;
  op: GroupOp;
  /** Empty for count. */
  field: string;
}

export interface GroupForm {
  keys: GroupKey[];
  values: GroupValue[];
}

export type MatchOp = 'is' | 'is_not' | 'one_of' | 'more_than' | 'less_than' | 'between' | 'since' | 'before';
export type ValueType = 'string' | 'number' | 'bool' | 'date';

export interface MatchCondition {
  field: string;
  op: MatchOp;
  type: ValueType;
  /** As typed: a date is a day, such as 2026-01-01, or a time with its zone. */
  values: string[];
}

export interface MatchForm {
  conditions: MatchCondition[];
}

export interface SortForm {
  keys: { field: string; descending: boolean }[];
}

export interface LimitForm {
  limit: string;
}

export type StepForm =
  | { kind: 'group'; form: GroupForm }
  | { kind: 'match'; form: MatchForm }
  | { kind: 'sort'; form: SortForm }
  | { kind: 'limit'; form: LimitForm };

export interface Step {
  stage: string;
  /** Where it is in the query, in JavaScript string positions. */
  from: number;
  to: number;
  kind: string;
  summary: string;
  /** The form that can take it whole, if one can. */
  form: StepForm | null;
  after: Fields;
}

export interface StepsReading {
  query: string;
  steps: Step[];
  before: Fields;
  /** Why the query can't be read as steps. Empty when it can. */
  unreadable: string;
}

function fields(f: StepFields | undefined): Fields {
  return f?.known ? f.fields.map(({ name, type }) => ({ name, type })) : null;
}

/** Reads the server's answer for a query. */
export function readingFrom(query: string, answer: ReadStepsResponse): StepsReading {
  const position = utf16Positions(query);
  const steps = answer.steps.map((s): Step => {
    let form: StepForm | null = null;
    switch (s.form.case) {
      case 'group':
        form = {
          kind: 'group',
          form: {
            keys: s.form.value.keys.map(({ name, field, unit, timeZone }) => ({ name, field, unit, timeZone })),
            values: s.form.value.values.map(({ name, op, field }) => ({ name, op: op as GroupOp, field })),
          },
        };
        break;
      case 'match':
        form = {
          kind: 'match',
          form: {
            conditions: s.form.value.conditions.map((c) => ({
              field: c.field,
              op: c.op as MatchOp,
              type: (c.values[0]?.type ?? 'string') as ValueType,
              values: c.values.map((v) => v.text),
            })),
          },
        };
        break;
      case 'sort':
        form = { kind: 'sort', form: { keys: s.form.value.keys.map(({ field, descending }) => ({ field, descending })) } };
        break;
      case 'limit':
        form = { kind: 'limit', form: { limit: String(s.form.value.limit) } };
        break;
    }
    return {
      stage: s.stage,
      from: position(s.range?.start ?? 0),
      to: position(s.range?.end ?? 0),
      kind: s.kind,
      summary: s.summary,
      form,
      after: fields(s.fieldsAfter),
    };
  });
  return { query, steps, before: fields(answer.fieldsBefore), unreadable: answer.unreadable };
}

/** Kinds whose summary is a list, after a colon. The others read on, as in “Group by month”. */
const listed = new Set(['Match', 'Choose fields', 'Add fields', 'Remove fields']);

/** A step in words, such as “Group by month of created_at: sum of total”. */
export function stepLabel({ kind, summary }: Pick<Step, 'kind' | 'summary'>): string {
  if (!summary) {
    return kind;
  }
  return listed.has(kind) ? `${kind}: ${summary}` : `${kind} ${summary}`;
}

/** The fields going into step i, as the one before it gives them. */
export function fieldsInto(reading: StepsReading, i: number): Fields {
  return i === 0 ? reading.before : (reading.steps[i - 1]?.after ?? null);
}

/*
 * Writing steps. A stage is built as a value and written out as JSON, never
 * by joining text, so whatever is typed into a form stays a value. Numbers are
 * kept as typed, so none changes.
 */

type Json = string | boolean | null | { raw: string } | Json[] | { entries: [string, Json][] };

function write(value: Json): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(write).join(', ')}]`;
  }
  if ('raw' in value) {
    return value.raw;
  }
  return `{${value.entries.map(([key, v]) => `${JSON.stringify(key)}: ${write(v)}`).join(', ')}}`;
}

const stage = (name: string, value: Json) => write({ entries: [[name, value]] });

/** What's wrong with a form, said to the person filling it in. */
export class FormError extends Error {}

const numberPattern = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/** The offset of a time zone from UTC at a time, in milliseconds. */
function offsetAt(time: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(time));
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - time;
}

/** A day's start in a time zone, as MongoDB's extended JSON writes a date. */
export function dayStart(day: string, zone: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const midnight = Date.UTC(year, month - 1, date);
  let time = midnight;
  // Twice, for a day whose offset changes in the hours before it.
  for (let i = 0; i < 2; i++) {
    time = midnight - offsetAt(time, zone);
  }
  return new Date(time).toISOString().replace('.000Z', 'Z');
}

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const timePattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function matchValue(text: string, type: ValueType, field: string, zone: string): Json {
  const value = text.trim();
  switch (type) {
    case 'string':
      return text;
    case 'number':
      if (!numberPattern.test(value)) {
        throw new FormError(`${field} is compared with a number, such as 10 or 2.5.`);
      }
      return { raw: value };
    case 'bool':
      if (value !== 'true' && value !== 'false') {
        throw new FormError(`${field} is compared with true or false.`);
      }
      return value === 'true';
    case 'date':
      if (dayPattern.test(value)) {
        return { entries: [['$date', dayStart(value, zone)]] };
      }
      if (timePattern.test(value)) {
        return { entries: [['$date', value]] };
      }
      throw new FormError(`${field} is compared with a day, such as 2026-01-01, or a time with its zone.`);
  }
}

/** A field's path, which can't be empty, start with $, or have an empty part. */
function checkField(field: string, what: string) {
  if (!field || field.startsWith('$') || field.split('.').some((part) => part === '')) {
    throw new FormError(`Choose a field ${what}.`);
  }
}

/** Writes a Match step's form as a stage. Dates are days in the connection's time zone. */
export function writeMatch({ conditions }: MatchForm, zone: string): string {
  const entries: [string, Json][] = [];
  for (const c of conditions) {
    checkField(c.field, 'for each condition');
    if (entries.some(([field]) => field === c.field)) {
      throw new FormError(`${c.field} is in two conditions. Put it in one.`);
    }
    const value = (i: number) => matchValue(c.values[i] ?? '', c.type, c.field, zone);
    const op = (name: string): Json => ({ entries: [[name, value(0)]] });
    let condition: Json;
    switch (c.op) {
      case 'is':
        condition = value(0);
        break;
      case 'is_not':
        condition = op('$ne');
        break;
      case 'one_of':
        if (c.values.length === 0) {
          throw new FormError(`Add a value for ${c.field}.`);
        }
        condition = { entries: [['$in', c.values.map((_, i) => value(i))]] };
        break;
      case 'more_than':
        condition = op('$gt');
        break;
      case 'less_than':
      case 'before':
        condition = op('$lt');
        break;
      case 'since':
        condition = op('$gte');
        break;
      case 'between':
        condition = { entries: [['$gte', value(0)], ['$lte', value(1)]] };
        break;
    }
    entries.push([c.field, condition]);
  }
  return stage('$match', { entries });
}

export const units = ['hour', 'day', 'week', 'month', 'quarter', 'year'] as const;

const accumulators: Record<Exclude<GroupOp, 'count'>, string> = { sum: '$sum', avg: '$avg', min: '$min', max: '$max' };

/** A name for what a group gives, unless one is typed: the field's last part, or its unit. */
function nameOf(field: string, unit = ''): string {
  return unit || field.split('.').at(-1) || field;
}

/** A name that a group's output can have. */
function checkName(name: string) {
  if (name.startsWith('$') || name.includes('.')) {
    throw new FormError(`“${name}” can’t be a name, which can’t start with $ or have a dot in it.`);
  }
}

/**
 * Writes a Group step's form as a stage. Dates are grouped in the connection's
 * time zone, written into the stage, and weeks start on Monday.
 */
export function writeGroup({ keys, values }: GroupForm, zone: string): string {
  const key = (k: GroupKey): Json => {
    checkField(k.field, 'to group by');
    if (!k.unit) {
      return `$${k.field}`;
    }
    const args: [string, Json][] = [
      ['date', `$${k.field}`],
      ['unit', k.unit],
      ['timezone', k.timeZone || zone],
    ];
    if (k.unit === 'week') {
      args.push(['startOfWeek', 'monday']);
    }
    return { entries: [['$dateTrunc', { entries: args }]] };
  };
  let id: Json = null;
  if (keys.length === 1 && !keys[0]!.name) {
    id = key(keys[0]!);
  } else if (keys.length > 0) {
    const named = keys.map((k): [string, Json] => [k.name || nameOf(k.field, k.unit), key(k)]);
    unique(named.map(([name]) => name));
    id = { entries: named };
  }
  const entries: [string, Json][] = [['_id', id]];
  for (const v of values) {
    let value: Json;
    if (v.op === 'count') {
      value = { entries: [['$sum', { raw: '1' }]] };
    } else {
      checkField(v.field, `for ${v.op === 'avg' ? 'the average' : `the ${v.op}`}`);
      value = { entries: [[accumulators[v.op], `$${v.field}`]] };
    }
    entries.push([v.name || (v.op === 'count' ? 'count' : nameOf(v.field)), value]);
  }
  unique(entries.map(([name]) => name));
  return stage('$group', { entries });
}

function unique(names: string[]) {
  for (const [i, name] of names.entries()) {
    checkName(name);
    if (names.indexOf(name) !== i) {
      throw new FormError(`Two things are named “${name}”. Name one of them something else.`);
    }
  }
}

export function writeSort({ keys }: SortForm): string {
  if (keys.length === 0) {
    throw new FormError('Add a field to sort by.');
  }
  const entries = keys.map(({ field, descending }): [string, Json] => {
    checkField(field, 'to sort by');
    return [field, { raw: descending ? '-1' : '1' }];
  });
  for (const [i, [field]] of entries.entries()) {
    if (entries.findIndex(([f]) => f === field) !== i) {
      throw new FormError(`${field} is in the sort twice. Keep one.`);
    }
  }
  return stage('$sort', { entries });
}

export function writeLimit({ limit }: LimitForm): string {
  const n = limit.trim();
  if (!/^[1-9]\d*$/.test(n)) {
    throw new FormError('The limit is a whole number, such as 10.');
  }
  return stage('$limit', { raw: n });
}

/** Writes any form as its stage. */
export function writeForm(form: StepForm, zone: string): string {
  switch (form.kind) {
    case 'group':
      return writeGroup(form.form, zone);
    case 'match':
      return writeMatch(form.form, zone);
    case 'sort':
      return writeSort(form.form);
    case 'limit':
      return writeLimit(form.form);
  }
}

/** The kinds of step that can be added, with forms first. */
export const formKinds = [
  { kind: 'match', label: 'Match' },
  { kind: 'group', label: 'Group' },
  { kind: 'sort', label: 'Sort' },
  { kind: 'limit', label: 'Limit' },
] as const;

/**
 * The steps without forms, as the shape of their stage and where in it to type,
 * which is selected once it's added.
 */
export const shapes = [
  { label: 'Unwind', stage: '{"$unwind": "$field"}', select: 'field' },
  { label: 'Look up', stage: '{"$lookup": {"from": "collection", "localField": "field", "foreignField": "_id", "as": "found"}}', select: 'collection' },
  { label: 'Add fields', stage: '{"$addFields": {"name": "$field"}}', select: 'name' },
  { label: 'Choose fields', stage: '{"$project": {"field": 1}}', select: 'field' },
  { label: 'Remove fields', stage: '{"$unset": "field"}', select: 'field' },
  { label: 'Add rows from', stage: '{"$unionWith": "collection"}', select: 'collection' },
  { label: 'Skip', stage: '{"$skip": 10}', select: '10' },
  { label: 'Count', stage: '{"$count": "count"}', select: 'count' },
] as const;

/** An empty form of a kind, to add a step with. */
export function emptyForm(kind: StepForm['kind']): StepForm {
  switch (kind) {
    case 'group':
      return { kind, form: { keys: [], values: [{ name: '', op: 'count', field: '' }] } };
    case 'match':
      return { kind, form: { conditions: [{ field: '', op: 'is', type: 'string', values: [''] }] } };
    case 'sort':
      return { kind, form: { keys: [{ field: '', descending: false }] } };
    case 'limit':
      return { kind, form: { limit: '10' } };
  }
}
