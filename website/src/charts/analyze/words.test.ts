import { describe, expect, test } from 'vitest';

import type { SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';
import type { Choices } from './analysis';
import { hourNow } from './clock';
import { dailySales } from './dailySales';
import { testEngine } from './testEngine';
import { describe as say } from './words';

const config: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'day' },
  y: [{ id: 'main', format: { type: 'currency', currency: 'USD', compact: true } }],
  series: [{ type: 'line', column: 'sales' }],
};
const words = (data: ChartData, { now, ...choices }: Choices & { now?: string } = {}, chart = config) =>
  say(testEngine({ config: chart, data, now, choices }), chart);

test('an ordinary chart has its patterns, trend, and summary', () => {
  const { limit, moves, confidence, patterns, summary } = words(dailySales({ days: 98 }));
  expect(limit).toBeNull();
  expect(moves).toHaveLength(1);
  expect(confidence).toMatch(/^At 95%, a day has to be about [\d.]+% off to be outside the expected range\.$/);
  expect(patterns.map(({ title, missing }) => [title, missing])).toEqual([
    ['Day of the week', null],
    ['Week of the month', null],
    ['Month', null],
    ['Quarter', null],
  ]);
  expect(summary.map(([name]) => name)).toEqual(['Average', 'Median', 'Lowest', 'Highest', 'Middle half']);
});

describe('patterns', () => {
  const patternsOf = (data: ChartData) => Object.fromEntries(words(data).patterns.map((pattern) => [pattern.kind, pattern]));
  test('have a row for each part, and say when they may mean nothing', () => {
    const { weekday, weekOfMonth, month, quarter } = patternsOf(dailySales({ days: 98 }));
    expect(weekday!.parts.map(([name]) => name)).toEqual([
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);
    expect(weekday!.parts[5]![1]).toMatch(/^\d+% higher$/);
    expect(weekday!.parts[0]![1]).toMatch(/^\d+% lower$/);
    expect(weekday!.doubt).toBeNull();
    expect(weekOfMonth!.parts.map(([name]) => name)).toEqual(['1 to 7', '8 to 14', '15 to 21', '22 to 28', '29 to the end']);
    expect(weekOfMonth!.doubt).toMatch(/chance/);
    expect(month!.parts.map(([name]) => name)).toEqual(['March', 'April', 'May', 'June']);
    expect(month!.doubt).toMatch(/under 2 years/);
    expect(quarter!.parts.map(([name]) => name)).toEqual(['Q1', 'Q2']);
    expect(quarter!.doubt).toMatch(/under 2 years/);
  });
  test('explain how they’re compared', () => {
    const daily = patternsOf(dailySales({ days: 98 }));
    expect(daily.weekday!.about).toEqual([
      'Glint takes the average for each day of the week, then compares each one with the average of them all.',
      'For example, “10% higher” for Saturday means that the average Saturday is 10% above that.',
      'Trends and unusual values are evened out first, so that they don’t skew it.',
    ]);
    expect(daily.weekOfMonth!.about[0]).toMatch(/^Glint takes the average day in each week of the month,/);
    expect(daily.month!.about).toEqual([
      'Glint takes the average day in each month, then compares each one with the average of them all.',
      'For example, “10% higher” for March means that the average day in March is 10% above that.',
      // With only one of each month, a trend can't be told apart, so it's still in there.
      'Unusual values are evened out first, so that they don’t skew it.',
    ]);
    expect(daily.quarter!.about[1]).toMatch(/the average day in Q1 is 10% above that\.$/);
  });
  test('that a chart can’t have say why', () => {
    const missing = ({ patterns }: ReturnType<typeof words>) =>
      Object.fromEntries(patterns.map((pattern) => [pattern.kind, pattern.missing]));
    // Every Monday of a year.
    const { columns, rows } = dailySales({ days: 364 });
    expect(missing(words({ columns, rows: rows.filter((_, i) => i % 7 === 0) }))).toEqual({
      weekday: 'needs daily values',
      weekOfMonth: null,
      month: null,
      quarter: null,
    });
    expect(missing(words(dailySales({ days: 30 })))).toMatchObject({ weekday: null, quarter: 'too few values' });
  });
});

test('a low last week isn’t called a trend, and the notes say it’s left out', () => {
  const { moves, notes } = words(dailySales({ days: 98, change: (i) => (i >= 91 ? 0.5 : 1) }));
  expect(moves).toHaveLength(1);
  expect(moves[0]!.title).toMatch(/Steady|No clear trend/);
  expect(notes).toEqual(['The last 7 days are outside what’s expected, so the trend and patterns leave them out.']);
  expect(words(dailySales({ days: 98 })).notes).toEqual([]);
});

test('a drop that stays has changed, and growth is increasing', () => {
  const changed = words(dailySales({ days: 120, change: (i) => (i >= 70 ? 0.7 : 1) })).moves[0]!;
  expect(changed.title).toBe('Changed');
  expect(changed.text).toMatch(/^Since about \w+day, May \d+, values have been around \d+% lower\.$/);
  const growing = words(dailySales({ days: 364, change: (i) => 1 + i / 700 })).moves[0]!;
  expect(growing.title).toBe('Increasing');
  expect(growing.text).toMatch(/^By about [\d.]+% a month \(between [\d.]+% and [\d.]+%\)\.$/);
});

test('a flat chart says what could still fit', () => {
  const trend = words(dailySales({ days: 60 })).moves[0]!;
  expect(trend.title).toMatch(/Steady|No clear trend/);
  expect(trend.text).toMatch(/between .*% lower and .*% higher by the end of the chart/);
});

describe('when it can’t tell, it says why', () => {
  const { columns, rows } = dailySales({ days: 98 });
  const limit = (data: ChartData) => {
    const { title, text } = words(data).limit!;
    return [title, text];
  };
  test('too little history', () => {
    expect(limit(dailySales({ days: 19 }))).toEqual([
      'Can’t tell',
      'Needs 28 days to say what’s normal. This chart has 19.',
    ]);
  });
  test('no dates', () => {
    const named = { columns: [{ name: 'day', type: 'text' }, columns[1]!], rows: rows.map(([, y], i) => [`Shop ${i}`, y!]) };
    expect(limit(named)).toEqual(['Can’t tell', 'The X axis has no dates, so there’s nothing to compare over time.']);
    expect(words(named).summary[2]![1]).toMatch(/, Shop \d+$/);
  });
  test('the same value every day', () => {
    expect(limit({ columns, rows: rows.map(([day]) => [day!, '120']) })).toEqual(['No change', 'Every value is $120.']);
  });
  test('cut off', () => {
    expect(limit({ columns, rows, truncated: true })[1]).toMatch(/more rows than Glint loads/);
  });
  test('days without rows', () => {
    const some = { columns, rows: rows.filter((_, i) => i % 3 === 0) };
    expect(limit(some)[1]).toMatch(/^\d+ of \d+ dates have no row\. Count them as 0/);
  });
  test('several values for a day', () => {
    expect(limit({ columns, rows: [...rows, rows[3]!] })[1]).toMatch(/^There are several values for Thursday, March 5\./);
  });
});

test('says what was left out', () => {
  const { columns, rows } = dailySales({ days: 98 });
  const { notes } = words(
    { columns, rows: rows.filter((_, i) => i % 7 !== 6).map((row, i) => (i === 10 ? [row[0]!, null] : row)) },
    { now: '2026-06-06T10:00' },
  );
  expect(notes).toEqual([
    'Today isn’t over, so it isn’t included.',
    '1 value is null, and is left out.',
    '13 of 96 days have no row, and are left out.',
    'Sundays never have a row.',
  ]);
});

test('no words say that a change is good or bad', () => {
  const said = [0.5, 0.8, 1, 1.2, 1.6].flatMap((size) => [
    words(dailySales({ days: 120, change: (i) => (i >= 113 ? size : 1) })),
    words(dailySales({ days: 120, change: (i) => (i >= 60 ? size : 1) })),
    words(dailySales({ days: 200, change: (i) => 1 + ((size - 1) * i) / 200 })),
  ]);
  expect(JSON.stringify(said)).not.toMatch(/good|bad|better|worse|healthy|warning|improv|declin|abnormal|normal|wrong/i);
});

test('the hour now is on the clock of the zone', () => {
  const now = new Date('2026-12-23T23:40:00Z');
  expect(hourNow('UTC', now)).toBe('2026-12-23T23:00');
  expect(hourNow('Asia/Tokyo', now)).toBe('2026-12-24T08:00');
  expect(hourNow('Nowhere/Special', now)).toMatch(/^2026-12-2\dT\d\d:00$/);
});
