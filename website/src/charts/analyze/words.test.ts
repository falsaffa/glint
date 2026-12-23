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

test('an ordinary chart is as expected', () => {
  const { answer, facts, confidence, outside, patterns, summary } = words(dailySales({ days: 98 }));
  expect(answer.title).toBe('As expected');
  expect(answer.text).toMatch(
    /^The last 7 days, June 1 to 7, averaged \$\d,\d{3} a day, and \$\d,\d{3} to \$\d,\d{3} is expected\.$/,
  );
  expect(facts.map(({ about }) => about)).toEqual(['trend']);
  expect(confidence).toMatch(/^At 95%, a week has to be about [\d.]+% off to count as different\.$/);
  expect(outside).toMatch(/of 98 days (is|are) outside the expected range\. About 5 would be outside by chance\.$/);
  expect(patterns[0]!.text).toMatch(/^Saturdays are usually \d+% higher than average, and Mondays \d+% lower\.$/);
  expect(patterns[0]!.parts).toHaveLength(7);
  expect(summary.map(([name]) => name)).toEqual(['Average', 'Median', 'Lowest', 'Highest', 'Middle half']);
});

test('a low last week is different', () => {
  const { answer } = words(dailySales({ days: 98, change: (i) => (i >= 91 ? 0.7 : 1) }));
  expect(answer.title).toBe('Different');
  expect(answer.text).toMatch(/^Lower than expected\. The last 7 days, June 1 to 7, averaged .* is expected\.$/);
});

test('a low last week is said once, and isn’t called a trend', () => {
  const { facts } = words(dailySales({ days: 98, change: (i) => (i >= 91 ? 0.5 : 1) }));
  expect(facts.map(({ about }) => about)).toEqual(['trend']);
  expect(facts[0]!.title).toMatch(/Steady|No clear trend/);
  expect(facts[0]!.text).toMatch(/ The last 7 days aren’t counted\.$/);
});

test('a strange latest day is different, and comes after a different week', () => {
  const { answer } = words(dailySales({ days: 98, change: (i) => (i === 97 ? 0.4 : 1) }));
  expect(answer).toMatchObject({ about: 'value', title: 'Different' });
  expect(answer.text).toMatch(/^Sunday, June 7 was far below the expected range: \$2,\d{3}, where /);
});

test('a drop that stays has changed, and growth is increasing', () => {
  const changed = words(dailySales({ days: 120, change: (i) => (i >= 70 ? 0.7 : 1) })).answer;
  expect(changed.title).toBe('Changed');
  expect(changed.text).toMatch(/^Since about \w+day, May \d+, values have been around \d+% lower\.$/);
  const growing = words(dailySales({ days: 364, change: (i) => 1 + i / 700 })).answer;
  expect(growing.title).toBe('Increasing');
  expect(growing.text).toMatch(/^By about [\d.]+% a month \(between [\d.]+% and [\d.]+%\)\.$/);
});

test('a flat chart says what could still fit', () => {
  const trend = words(dailySales({ days: 60 })).facts.find(({ about }) => about === 'trend')!;
  expect(trend.title).toMatch(/Steady|No clear trend/);
  expect(trend.text).toMatch(/between .*% lower and .*% higher by the end of the chart/);
});

describe('when it can’t tell, it says why', () => {
  const { columns, rows } = dailySales({ days: 98 });
  const answer = (data: ChartData, chart = config) => {
    const { title, text } = words(data, {}, chart).answer;
    return [title, text];
  };
  test('too little history', () => {
    expect(answer(dailySales({ days: 19 }))).toEqual([
      'Can’t tell',
      'Needs 28 days to say what’s normal. This chart has 19.',
    ]);
  });
  test('no dates', () => {
    const named = { columns: [{ name: 'day', type: 'text' }, columns[1]!], rows: rows.map(([, y], i) => [`Shop ${i}`, y!]) };
    expect(answer(named)).toEqual(['Can’t tell', 'The X axis has no dates, so there’s nothing to compare over time.']);
    expect(words(named).summary[2]![1]).toMatch(/, Shop \d+$/);
  });
  test('the same value every day', () => {
    expect(answer({ columns, rows: rows.map(([day]) => [day!, '120']) })).toEqual(['No change', 'Every value is $120.']);
  });
  test('cut off', () => {
    expect(answer({ columns, rows, truncated: true })[1]).toMatch(/more rows than Glint loads/);
  });
  test('days without rows', () => {
    const some = { columns, rows: rows.filter((_, i) => i % 3 === 0) };
    expect(answer(some)[1]).toMatch(/^\d+ of \d+ dates have no row\. Count them as 0/);
  });
  test('several values for a day', () => {
    expect(answer({ columns, rows: [...rows, rows[3]!] })[1]).toMatch(/^There are several values for Thursday, March 5\./);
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
