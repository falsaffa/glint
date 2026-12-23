import { describe, expect, test } from 'vitest';

import { compileChart } from '../compile';
import type { SeriesChartConfig, SeriesConfig } from '../config';
import { resolveChart, type ChartData, type ResolvedSeriesChart } from '../resolve';
import { chartThemes } from '../theme';
import { tooltipContent } from '../tooltip';
import { lineNames, type Choices, type LineName } from './analysis';
import { dailySales } from './dailySales';
import { makeOverlay } from './overlay';
import { makeRequest } from './request';
import { testEngine } from './testEngine';

/** 98 days, with day 40 far too low. */
const data = dailySales({ days: 98, change: (i) => (i === 40 ? 0.3 : 1) });
const make = (series: Partial<SeriesConfig> = {}, more: Partial<SeriesChartConfig> = {}): SeriesChartConfig => ({
  version: 1,
  type: 'series',
  x: { column: 'day' },
  series: [{ type: 'line', column: 'sales', ...series } as SeriesConfig],
  ...more,
});

function overlayOf(config: SeriesChartConfig, rows: ChartData = data, show: readonly LineName[] = lineNames, choices: Choices = {}) {
  const resolved = resolveChart(config, rows);
  if (!resolved.ok) {
    throw new Error(resolved.problems[0]!.message);
  }
  const chart = resolved.value as ResolvedSeriesChart;
  const analysis = testEngine(makeRequest(config, rows, '2027-01-01T00:00', choices));
  return { chart, analysis, overlay: makeOverlay(chart, analysis, show) };
}

const april11 = Date.UTC(2026, 3, 11);

describe('places', () => {
  test('are times on an axis of dates', () => {
    const { overlay, chart } = overlayOf(make());
    expect(overlay!.band.map(({ x }) => x)).toEqual(chart.series[0]!.points.map(({ x }) => x));
    expect(overlay!.rings.find(({ far }) => far)).toEqual({ x: april11, y: Number(data.rows[40]![1]), far: true });
    expect(overlay!.lines.map(({ label }) => label)).toEqual(['Average', 'Median']);
  });

  test('are categories on a bar chart, even with the latest first', () => {
    const ring = (sort: 'none' | 'descending') =>
      overlayOf(make({ type: 'bar' }, { x: { column: 'day', sort } })).overlay!.rings.find(({ far }) => far)!.x;
    expect(ring('none')).toBe(40);
    expect(ring('descending')).toBe(97 - 40);
  });

  test('keep the time that days are written with', () => {
    const { columns, rows } = data;
    const times = { columns: [{ name: 'day', type: 'timestamptz' }, columns[1]!], rows: rows.map(([day, y]) => [`${day!} 05:00:00+00`, y!]) };
    expect(overlayOf(make(), times).overlay!.rings.find(({ far }) => far)!.x).toBe(april11 + 5 * 3_600_000);
  });

  test('belong to the chosen group of a split series', () => {
    const { columns, rows } = data;
    const split = {
      columns: [...columns, { name: 'shop', type: 'text' }],
      rows: rows.flatMap(([day, y], i) => [[day!, y!, 'East'], [day!, String(500 + (i % 5)), 'West']]),
    };
    const config = make({ splitBy: { column: 'shop' } });
    expect(overlayOf(config, split).overlay!.series).toBe(0);
    const west = overlayOf(config, split, lineNames, { group: 'West' });
    expect(west.overlay!.series).toBe(1);
    expect(west.overlay!.lines[0]!.value).toBeCloseTo(502, 0);
  });
});

describe('what is drawn', () => {
  test('is only what is chosen', () => {
    expect(overlayOf(make(), data, []).overlay).toBeNull();
    const { band, trend, rings, lines } = overlayOf(make(), data, ['median']).overlay!;
    expect([band, trend, rings, lines.length]).toEqual([[], null, [], 1]);
  });

  test('is nothing on a stacked series, whose bars don’t start at zero', () => {
    expect(overlayOf(make({ type: 'bar', stack: 'all' })).overlay).toBeNull();
  });

  test('stays above zero on a log scale', () => {
    const { overlay, analysis } = overlayOf(make({}, { y: [{ id: 'main', scale: 'log' }] }));
    const lowest = analysis.summary!.lowest.value;
    expect(Math.min(...overlay!.band.map(({ low }) => low))).toBeGreaterThanOrEqual(lowest);
  });

  test('has no ring for a day without a row', () => {
    const some = { columns: data.columns, rows: data.rows.filter((_, i) => i !== 50) };
    const { overlay, analysis } = overlayOf(make(), some, lineNames, { missingDates: 'zero' });
    expect(analysis.values.find(({ filled }) => filled)!.place).toBe('below');
    expect(overlay!.rings.some(({ y }) => y === 0)).toBe(false);
  });

  test('has only the average and median without dates', () => {
    const named = { columns: [{ name: 'day', type: 'text' }, data.columns[1]!], rows: data.rows.slice(0, 5) };
    const { band, trend, rings, lines } = overlayOf(make({ type: 'bar' }), named).overlay!;
    expect([band, trend, rings, lines.length]).toEqual([[], null, [], 2]);
  });
});

describe('a marked stretch', () => {
  const span = { from: '2026-04-06', to: '2026-04-12' };
  const marked = (config: SeriesChartConfig, rows = data) => {
    const { chart, analysis } = overlayOf(config, rows);
    return makeOverlay(chart, analysis, [], span)?.marked;
  };
  test('covers whole days on an axis of dates', () => {
    const noon = Date.UTC(2026, 3, 5, 12);
    expect(marked(make())).toEqual({ from: noon, to: noon + 7 * 86_400_000 });
  });
  test('covers its categories, whichever have a row, in either order', () => {
    expect(marked(make({ type: 'bar' }))).toEqual({ from: 35, to: 41 });
    expect(marked(make({ type: 'bar' }, { x: { column: 'day', sort: 'descending' } }))).toEqual({ from: 56, to: 62 });
    const some = { columns: data.columns, rows: data.rows.filter((_, i) => i !== 35) };
    expect(marked(make({ type: 'bar' }), some)).toEqual({ from: 35, to: 40 });
  });
  test('works on a stacked series, where nothing else does', () => {
    expect(marked(make({ type: 'bar', stack: 'all' }))).toEqual({ from: 35, to: 41 });
  });
});

test('the chart’s own series stay as they are, but for the rings', () => {
  for (const orientation of ['vertical', 'horizontal'] as const) {
    const { chart, overlay } = overlayOf(make({ type: 'bar' }, { orientation }));
    const series = (from: ReturnType<typeof compileChart>) => from.series as Record<string, unknown>[];
    const plain = series(compileChart(chart, chartThemes.light));
    const drawn = series(compileChart(chart, chartThemes.light, overlay));
    expect(drawn.map(({ type }) => type)).toEqual(['bar', 'custom', 'line', 'line', 'line']);
    const { markPoint, ...bar } = drawn[0]!;
    const tidy = (value: unknown) => JSON.stringify(value);
    expect(tidy(bar)).toBe(tidy(plain[0]));
    const { coord } = (markPoint as { data: { coord: number[] }[] }).data.at(-1)!;
    const ring = overlay!.rings.at(-1)!;
    expect(coord).toEqual(orientation === 'horizontal' ? [ring.y, ring.x] : [ring.x, ring.y]);
  }
});

test('the tooltip says what was expected, for the series it’s about', () => {
  const { chart, overlay } = overlayOf(make());
  const tooltip = (dataIndex: number, over = overlay) =>
    (tooltipContent(chart, ['#000'], chartThemes.light, [{ seriesIndex: 0, dataIndex }, { seriesIndex: 1, dataIndex }], over) as HTMLElement)
      .textContent;
  expect(tooltip(40)).toMatch(/salesBelow the expected [\d,]+ to [\d,]+$/);
  expect(tooltip(41)).toMatch(/Within the expected [\d,]+ to [\d,]+$/);
  expect(tooltip(41, null)).not.toMatch(/expected/);
});
