import { expect, test } from 'vitest';

import { fixedDates, localToday } from './fixedDates';
import { describeTime, type TimeValue } from './time';

const fixed = (value: TimeValue, today: string) => describeTime(fixedDates(value, today)!);

test('the last few days, weeks, or months end today, and count it', () => {
  expect(fixed({ kind: 'relative', relative: 'last', count: 30, unit: 'day' }, '2026-12-25')).toBe('Nov 26 – Dec 25, 2026');
  expect(fixed({ kind: 'relative', relative: 'last', count: 1, unit: 'day' }, '2026-12-25')).toBe('On Dec 25, 2026');
  expect(fixed({ kind: 'relative', relative: 'last', count: 2, unit: 'week' }, '2026-12-25')).toBe('Dec 12 – Dec 25, 2026');
  expect(fixed({ kind: 'relative', relative: 'last', count: 3, unit: 'month' }, '2026-12-25')).toBe('Sep 26 – Dec 25, 2026');
  expect(fixed({ kind: 'relative', relative: 'last', count: 1, unit: 'year' }, '2026-03-01')).toBe('Mar 2, 2025 – Mar 1, 2026');
});

test('this and the previous unit are whole, and weeks start on Monday', () => {
  // Dec 25, 2026 is a Friday.
  expect(fixed({ kind: 'relative', relative: 'this', count: 0, unit: 'week' }, '2026-12-25')).toBe('Dec 21 – Dec 27, 2026');
  expect(fixed({ kind: 'relative', relative: 'previous', count: 0, unit: 'week' }, '2026-12-25')).toBe('Dec 14 – Dec 20, 2026');
  expect(fixed({ kind: 'relative', relative: 'this', count: 0, unit: 'month' }, '2026-12-25')).toBe('Dec 1 – Dec 31, 2026');
  expect(fixed({ kind: 'relative', relative: 'previous', count: 0, unit: 'month' }, '2026-03-15')).toBe('Feb 1 – Feb 28, 2026');
  expect(fixed({ kind: 'relative', relative: 'this', count: 0, unit: 'quarter' }, '2026-11-02')).toBe('Oct 1 – Dec 31, 2026');
  expect(fixed({ kind: 'relative', relative: 'previous', count: 0, unit: 'year' }, '2026-06-01')).toBe('Jan 1 – Dec 31, 2025');
  expect(fixed({ kind: 'relative', relative: 'this', count: 0, unit: 'day' }, '2026-12-25')).toBe('On Dec 25, 2026');
  expect(fixed({ kind: 'relative', relative: 'previous', count: 0, unit: 'day' }, '2026-01-01')).toBe('On Dec 31, 2025');
});

test('a period that isn’t relative has nothing to fix', () => {
  expect(fixedDates({ kind: 'all' }, '2026-12-25')).toBeNull();
  expect(fixedDates({ kind: 'absolute', from: null, to: null }, '2026-12-25')).toBeNull();
});

test('today is the date where the person is', () => {
  expect(localToday(new Date(2026, 11, 25, 23, 59))).toBe('2026-12-25');
  expect(localToday(new Date(2026, 0, 1, 0, 1))).toBe('2026-01-01');
});
