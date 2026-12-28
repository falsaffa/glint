import { expect, test } from 'vitest';

import {
  columnLabel,
  decodeTime,
  describeTime,
  encodeTime,
  fromProto,
  toProto,
  utf16Positions,
  type TimeValue,
} from './time';

const day = (value: string, inclusive = true) => ({ value, inclusive });

test('puts periods into words', () => {
  const cases: [TimeValue, string][] = [
    [{ kind: 'all' }, 'All time'],
    [{ kind: 'relative', relative: 'last', count: 30, unit: 'day' }, 'Last 30 days'],
    [{ kind: 'relative', relative: 'last', count: 1, unit: 'week' }, 'Last 1 week'],
    [{ kind: 'relative', relative: 'this', count: 0, unit: 'day' }, 'Today'],
    [{ kind: 'relative', relative: 'previous', count: 0, unit: 'day' }, 'Yesterday'],
    [{ kind: 'relative', relative: 'previous', count: 0, unit: 'quarter' }, 'Previous quarter'],
    [{ kind: 'absolute', from: day('2026-01-01'), to: null }, 'Since Jan 1, 2026'],
    [{ kind: 'absolute', from: day('2026-01-01', false), to: null }, 'After Jan 1, 2026'],
    [{ kind: 'absolute', from: null, to: day('2026-02-01', false) }, 'Before Feb 1, 2026'],
    // Up to Feb 1 is through Jan 31, and BETWEEN includes its last day.
    [{ kind: 'absolute', from: day('2026-01-01'), to: day('2026-02-01', false) }, 'Jan 1 – Jan 31, 2026'],
    [{ kind: 'absolute', from: day('2026-01-01'), to: day('2026-01-31') }, 'Jan 1 – Jan 31, 2026'],
    [{ kind: 'absolute', from: day('2025-12-15'), to: day('2026-01-15', false) }, 'Dec 15, 2025 – Jan 14, 2026'],
    [{ kind: 'absolute', from: day('2026-01-01'), to: day('2026-01-01') }, 'On Jan 1, 2026'],
    [
      { kind: 'absolute', from: day('2026-01-01T09:30:00+02:00'), to: day('2026-01-02T00:00:00', false) },
      'Since Jan 1, 2026, 9:30 AM UTC+02:00, before Jan 2, 2026, 12:00 AM',
    ],
  ];
  for (const [value, words] of cases) {
    expect(describeTime(value)).toBe(words);
  }
});

test('keeps periods in the address and reads them back', () => {
  const values: TimeValue[] = [
    { kind: 'all' },
    { kind: 'relative', relative: 'last', count: 30, unit: 'day' },
    { kind: 'relative', relative: 'this', count: 0, unit: 'month' },
    { kind: 'absolute', from: day('2026-01-01'), to: day('2026-02-01', false) },
    { kind: 'absolute', from: null, to: day('2026-02-01T09:00:00Z', true) },
  ];
  for (const value of values) {
    expect(decodeTime(encodeTime(value))).toEqual(value);
    expect(fromProto(toProto(value))).toEqual(value);
  }
  expect(encodeTime(values[3]!)).toBe('[2026-01-01,2026-02-01)');
  for (const junk of ['', 'last-0-day', 'this-fortnight', '[,)', "[2026-01-01'),", '(2026-01-01;DROP,)']) {
    expect(decodeTime(junk)).toBeNull();
  }
});

test('names filters after their column', () => {
  expect(columnLabel('created_at')).toBe('Created at');
  expect(columnLabel('orderedOn')).toBe('Ordered on');
  // A MongoDB field's path.
  expect(columnLabel('customer.region')).toBe('Customer region');
  expect(columnLabel('')).toBe('Time');
});

test('counts positions the way JavaScript does', () => {
  // The server counts 😀 once, and JavaScript twice.
  const position = utf16Positions('😀 a');
  expect([position(0), position(1), position(2), position(3)]).toEqual([0, 2, 3, 4]);
});
