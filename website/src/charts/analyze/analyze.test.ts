import { describe, expect, test } from 'vitest';

import type { SeriesChartConfig } from '../config';
import { sampleData } from '../../features/playground/samples';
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
  'an ordinary quarter': { config: sales, data: dailySales({ days: 98 }), now: '2026-06-08T09:00' },
  'a low last week': {
    config: sales,
    data: dailySales({ days: 98, change: (i) => (i >= 91 ? 0.7 : 1) }),
    choices: { confidence: 99 },
  },
  'one bad day, and a day that is not over': {
    config: { ...sales, series: [{ type: 'bar', column: 'sales' }] },
    data: dailySales({ days: 90, change: (i) => (i === 50 ? 0.2 : 1) }),
    now: '2026-05-30T14:30',
  },
  'steady growth over a year': {
    config: sales,
    data: dailySales({ days: 364, change: (i) => 1 + i / 700 }),
    choices: { confidence: 90 },
  },
  'a drop that stays, with days missing': {
    config: { ...sales, analysis: { series: 0, missingDates: 'skip', show: ['range'] } } as SeriesChartConfig,
    data: (({ columns, rows }) => ({ columns, rows: rows.filter((_, i) => i % 11 !== 3) }))(
      dailySales({ days: 120, change: (i) => (i >= 70 ? 0.7 : 1) }),
    ),
  },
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
    const { data, config, now, choices } = request;
    return { name, request: { config, ...data, now, choices }, answer: analyze(request) };
  });
  // backend/internal/analysis checks that Go gets the same answers. `make generate` rewrites it.
  await expect(`${JSON.stringify(examples, null, 1)}\n`).toMatchFileSnapshot(
    '../../../../backend/internal/analysis/testdata/examples.json',
  );
});

describe('what it says', () => {
  const answer = (name: string) => analyze(requests[name]!);

  test('nothing much, about an ordinary quarter', () => {
    const { step, latest, change, patterns, trend, values, limit } = answer('an ordinary quarter');
    expect([step, limit, change]).toEqual(['day', null, null]);
    expect(latest).toMatchObject({ kind: 'latest', from: '2026-06-01', to: '2026-06-07', place: 'inside' });
    expect(['steady', 'unclear']).toContain(trend!.direction);
    expect(values.some((value) => value.far)).toBe(false);
    const saturday = patterns.find(({ kind }) => kind === 'weekday')!.parts.find(({ part }) => part === 6)!;
    expect(saturday.share).toBeGreaterThan(0.15);
  });

  test('that a low week is different, even at 99%', () => {
    expect(answer('a low last week').latest!.place).toBe('below');
  });

  test('which day was far outside, and that today is left out', () => {
    const { values, notes } = answer('one bad day, and a day that is not over');
    expect(values.filter((value) => value.far).map(({ at, place }) => [at, place])).toEqual([['2026-04-21', 'below']]);
    expect(notes).toContainEqual({ code: 'unfinished', at: '2026-05-30' });
  });

  test('how fast values grow', () => {
    const { trend } = answer('steady growth over a year');
    expect(trend).toMatchObject({ direction: 'increasing', per: 'month' });
    expect(trend!.overall!.value).toBeGreaterThan(0.35);
  });

  test('when values moved to a new level', () => {
    const { change } = answer('a drop that stays, with days missing');
    expect(Math.abs(Date.parse(change!.at) - Date.parse('2026-05-11'))).toBeLessThan(4 * 86_400_000);
    expect(change!.share).toBeCloseTo(-0.3, 1);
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
