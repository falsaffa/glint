import { describe, expect, test } from 'vitest';

import type { SeriesChartConfig } from '../config';
import { sampleData } from '../samples/data';
import type { AnalysisRequest } from './analysis';
import { dailySales } from './dailySales';
import { testEngine as analyze } from './testEngine';

const sales: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'day' },
  series: [{ type: 'line', column: 'sales' }],
};

/** Requests that the server's tests answer too, from the file below. */
const requests: Record<string, AnalysisRequest> = {
  'an ordinary quarter': { config: sales, data: dailySales({ days: 98 }) },
  'percentiles, and a wider range': {
    config: sales,
    data: dailySales({ days: 98, change: (i) => (i >= 91 ? 0.7 : 1) }),
    choices: { confidence: 99, percentiles: [90, 12.5, 25] },
  },
  'one bad day, without the last': {
    config: { ...sales, series: [{ type: 'bar', column: 'sales' }] },
    data: dailySales({ days: 90, change: (i) => (i === 50 ? 0.2 : 1) }),
    choices: { leaveOutLast: true },
  },
  'steady growth over a year': {
    config: sales,
    data: dailySales({ days: 364, change: (i) => 1 + i / 700 }),
    choices: { confidence: 90 },
  },
  'days missing, with what the chart keeps': {
    config: { ...sales, analysis: { series: 0, percentiles: [75], leaveOutLast: true, missingDates: 'zero', show: ['range'] } } as SeriesChartConfig,
    data: (({ columns, rows }) => ({ columns, rows: rows.filter((_, i) => i % 11 !== 3) }))(dailySales({ days: 120 })),
  },
  'the second series with lines on a chart': {
    config: {
      ...sales,
      series: [...sales.series, { type: 'bar', column: 'sales' }],
      analysis: { series: 0, confidence: 90, leaveOutLast: true, show: ['trend'], others: [{ series: 1, percentiles: [10], show: ['trend'] }] },
    },
    data: dailySales({ days: 30 }),
    choices: { series: 1 },
  },
  'two days': { config: sales, data: dailySales({ days: 2 }) },
  'one group, by week': {
    config: {
      ...sales,
      x: { column: 'week' },
      series: [{ type: 'bar', column: 'revenue', splitBy: { column: 'quarter' } }],
    },
    data: sampleData,
    choices: { group: 'Q2' },
  },
  categories: { config: { ...sales, x: { column: 'quarter' }, series: [{ type: 'bar', column: 'revenue' }] }, data: sampleData },
};

test('gives the answers that the server gives', async () => {
  const examples = Object.entries(requests).map(([name, request]) => {
    const { data, config, choices } = request;
    return { name, request: { config, ...data, choices }, answer: analyze(request) };
  });
  // backend/internal/analysis checks that Go gets the same answers. `make generate` rewrites it.
  await expect(`${JSON.stringify(examples, null, 1)}\n`).toMatchFileSnapshot(
    '../../../../backend/internal/analysis/testdata/examples.json',
  );
});

describe('what it works out', () => {
  const answer = (name: string) => analyze(requests[name]!);

  test('has a trend line, a range, and every value', () => {
    const { axis, summary, trend, range, values } = answer('an ordinary quarter');
    expect([axis, summary!.count, values.length]).toEqual(['dates', 98, 98]);
    expect(trend).toMatchObject({ per: 'day', rSquaredByChance: 1 / 97 });
    expect(trend!.rSquared).toBeLessThan(0.1);
    expect(range!.inside / 98).toBeGreaterThan(0.9);
    expect(values[0]).toMatchObject({ at: '2026-03-02', trend: trend!.start });
  });

  test('finds the day that is far too low, and leaves out the last', () => {
    const { values, notes, summary } = answer('one bad day, without the last');
    expect(values.filter(({ place }) => place === 'below').map(({ at }) => at)).toEqual(['2026-04-21']);
    expect(notes).toEqual([{ code: 'lastLeftOut', at: '2026-05-30' }]);
    expect(summary!.count).toBe(89);
  });

  test('follows growth', () => {
    const { trend } = answer('steady growth over a year');
    expect(trend!.share).toBeCloseTo(0.5, 1);
    expect(trend!.rSquared).toBeGreaterThan(0.4);
  });

  test('uses what the chart keeps, and ignores what no longer does anything', () => {
    const { settings, summary } = answer('days missing, with what the chart keeps');
    expect(settings).toEqual({ series: 0, group: null, confidence: 95, percentiles: [75], leaveOutLast: true });
    expect(summary!.count).toBe(108);
  });

  test('uses what the chart keeps for each series, and leaves out the last value of all of them', () => {
    const { settings } = answer('the second series with lines on a chart');
    expect(settings).toEqual({ series: 1, group: null, confidence: 95, percentiles: [10], leaveOutLast: true });
  });

  test('has a line for two values, but no range, and neither a line for names', () => {
    expect(answer('two days')).toMatchObject({ trend: { rSquared: 1 }, range: null });
    expect(answer('categories')).toMatchObject({ axis: 'names', trend: null, range: { inside: expect.any(Number) as number } });
  });
});

test('is quick', () => {
  const request = { config: sales, data: dailySales({ days: 365 }) };
  analyze(request);
  const start = performance.now();
  analyze(request);
  expect(performance.now() - start).toBeLessThan(1000);
});

test('says so when it does not understand', () => {
  expect(() => analyze({ config: sales, data: { columns: [], rows: 'x' as never } })).toThrow(/didn't understand/);
});
