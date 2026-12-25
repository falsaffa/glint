import { expect, test } from 'vitest';

import type { SeriesChartConfig } from '../config';
import type { ChartData } from '../resolve';
import type { Choices } from './analysis';
import { dailySales } from './dailySales';
import { testEngine } from './testEngine';
import { describe as say, percentileName } from './words';

const config: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'day' },
  y: [{ id: 'main', format: { type: 'currency', currency: 'USD', compact: true } }],
  series: [{ type: 'line', column: 'sales' }],
};
const analyze = (data: ChartData, choices: Choices = {}, chart = config) => testEngine({ config: chart, data, choices });
const words = (data: ChartData, choices: Choices = {}, chart = config) => say(analyze(data, choices, chart), chart)!;
const table = (type: string, rows: (string | null)[][]): ChartData => ({
  columns: [{ name: 'day', type }, { name: 'sales', type: 'numeric' }],
  rows,
});

test('an ordinary chart has its numbers, and how to read them', () => {
  const { average, percentiles, trend, range, summary, notes } = words(dailySales({ days: 98 }), { percentiles: [25, 75] });
  expect(average).toMatch(/^\$\d,\d{3}$/);
  expect(percentiles).toEqual([expect.stringMatching(/^25th \$\d,\d{3}$/), expect.stringMatching(/^75th \$\d,\d{3}$/)]);
  expect(trend.rows).toEqual([
    ['Start to end', expect.stringMatching(/^\$[\d,]+ to \$[\d,]+ \([+−][\d.]+%\)$/)],
    ['Slope', expect.stringMatching(/^[+−]\$[\d.]+ a day$/)],
    ['R²', expect.stringMatching(/^0\.\d\d$/)],
  ]);
  expect(trend.text).toEqual([
    expect.stringMatching(/^The line accounts for [\d.]+% of the ups and downs\. The rest is how far values are from it\.$/),
  ]);
  expect(range.rows).toEqual([
    ['Width', expect.stringMatching(/^±\$[\d,]+ \(\d+% of the average\)$/)],
    ['Values inside', expect.stringMatching(/^\d\d of 98 \(\d+%\)$/)],
  ]);
  expect(range.text).toEqual([]);
  expect(summary.map(([name]) => name)).toEqual(['Values', 'Lowest', 'Highest', 'Standard deviation']);
  expect(summary[1]![1]).toMatch(/^\$[\d,]+, \w+day, \w+ \d+$/);
  expect(notes).toEqual([]);
});

test('it never draws a conclusion', () => {
  const all = [
    dailySales({ days: 98, change: (i) => (i >= 91 ? 0.4 : 1) }),
    dailySales({ days: 98, change: (i) => 1 + i / 50 }),
    dailySales({ days: 5 }),
  ].map((data) => JSON.stringify(words(data)));
  for (const text of all) {
    expect(text).not.toMatch(/increas|decreas|steady|unusual|expected|normal|typical|better|worse|good|bad/i);
  }
});

test('with few values, it says how much of R² is chance', () => {
  expect(words(dailySales({ days: 5 })).trend.text[1]).toBe('With 5 values, chance alone gives about 0.25.');
  expect(words(dailySales({ days: 20 })).trend.text).toHaveLength(1);
  expect(words(dailySales({ days: 2 }))).toMatchObject({
    trend: { text: ['With 2 values, the line always goes through both, so R² says nothing.'] },
    range: { rows: [], text: ['A range needs 3 values, and there are only 2.'] },
  });
  expect(words(dailySales({ days: 1 }))).toMatchObject({
    trend: { rows: [], text: ['A trend line needs 2 values, and there’s only 1.'] },
    range: { rows: [], text: ['A range needs 3 values, and there is only 1.'] },
  });
});

test('values that are all the same have no R²', () => {
  const { trend } = words(table('date', [['2026-03-01', '5'], ['2026-03-02', '5'], ['2026-03-03', '5']]));
  expect(trend.rows.map(([, value]) => value)).toEqual(['$5 to $5 (0%)', '$0 a day', '–']);
  expect(trend.text).toEqual(['Every value is the same, so there are no ups and downs for the line to account for.']);
});

test('names have no trend line, and a range around the average', () => {
  const { trend, range, summary } = words(table('text', [['Leeds', '4'], ['York', '7'], [null, '5']]));
  expect(trend).toEqual({ rows: [], text: ['The X axis holds names, which have no order for a trend line to follow.'] });
  expect(range.text).toEqual(['It’s around the average, since there’s no trend line.']);
  expect(summary[1]).toEqual(['Lowest', '$4, Leeds']);
});

test('slopes and places follow what X holds', () => {
  const slope = (data: ChartData) => words(data).trend.rows[1]![1];
  expect(slope(table('int4', [['1', '10'], ['2', '12'], ['3', '14']]))).toBe('+$2 for each 1 along X');
  const hours = table('timestamp', [['2026-03-01 09:00:00', '9'], ['2026-03-01 10:00:00', '6'], ['2026-03-01 11:00:00', '3']]);
  expect(slope(hours)).toBe('−$3 an hour');
  expect(words(hours).summary[1]![1]).toBe('$3, Sunday, March 1, 11:00');
  const months = table('date', [['2025-11-01', '3'], ['2025-12-01', '4'], ['2026-01-01', '6']]);
  expect(words(months).summary[2]![1]).toBe('$6, January 2026');
});

test('what isn’t counted is said', () => {
  const { columns, rows } = dailySales({ days: 10 });
  const some = { columns, rows: rows.map(([day, sales], i) => [day!, i === 3 || i === 4 ? null : sales!]), truncated: true };
  expect(words(some, { leaveOutLast: true }).notes).toEqual([
    'The results were cut off, so these numbers are only for the rows that were loaded.',
    '2 rows without a value aren’t counted.',
    'Wednesday, March 11 is left out.',
  ]);
});

test('percentiles have their names', () => {
  expect([1, 2, 3, 11, 12, 21, 25, 90, 99.9, 12.5].map(percentileName)).toEqual([
    '1st', '2nd', '3rd', '11th', '12th', '21st', '25th', '90th', '99.9th', '12.5th',
  ]);
});
