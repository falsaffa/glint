import { describe, expect, test } from 'vitest';

import { contrast, parseColor } from '../colors';
import { compileChart } from '../compile';
import type { SeriesChartConfig, SeriesConfig } from '../config';
import { resolveChart, type ChartData, type ResolvedSeriesChart } from '../resolve';
import { chartThemes, lighterColor } from '../theme';
import { tooltipContent } from '../tooltip';
import { lineNames, type Choices, type LineName } from './analysis';
import { dailySales } from './dailySales';
import { makeOverlay, type Overlay } from './overlay';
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
  const analysis = testEngine(makeRequest(config, rows, choices));
  return { chart, analysis, overlay: makeOverlay(chart, analysis, show) };
}

const april11 = Date.UTC(2026, 3, 11);

describe('places', () => {
  test('are times on an axis of dates', () => {
    const { overlay, chart } = overlayOf(make());
    expect(overlay!.band.map(({ x }) => x)).toEqual(chart.series[0]!.points.map(({ x }) => x));
    expect(overlay!.rings).toContainEqual({ x: april11, y: Number(data.rows[40]![1]) });
    expect(overlay!.lines.map(({ label }) => label)).toEqual(['Average', 'Median']);
  });

  test('are categories on a bar chart, even with the latest first', () => {
    const lowest = (sort: 'none' | 'descending') =>
      overlayOf(make({ type: 'bar' }, { x: { column: 'day', sort } })).overlay!.rings.find(({ y }) => y === Number(data.rows[40]![1]))!.x;
    expect(lowest('none')).toBe(40);
    expect(lowest('descending')).toBe(97 - 40);
  });

  test('keep the time that days are written with', () => {
    const { columns, rows } = data;
    const times = { columns: [{ name: 'day', type: 'timestamptz' }, columns[1]!], rows: rows.map(([day, y]) => [`${day!} 05:00:00+00`, y!]) };
    expect(overlayOf(make(), times).overlay!.rings.map(({ x }) => x)).toContain(april11 + 5 * 3_600_000);
  });

  test('are numbers on an axis of numbers, with a trend line along them', () => {
    const numbers = { columns: [{ name: 'day', type: 'int4' }, data.columns[1]!], rows: [['10', '1'], ['30', '3'], ['20', '2.5']] };
    const { overlay } = overlayOf(make({}, { x: { column: 'day', type: 'number' } }), numbers);
    expect(overlay!.trend!.points.map(({ x }) => x)).toEqual([10, 20, 30]);
    expect(overlay!.band).toHaveLength(3);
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

  test('has a line for each percentile that was chosen', () => {
    const { lines } = overlayOf(make(), data, [], { percentiles: [25, 99.5] }).overlay!;
    expect(lines.map(({ label, kind }) => [label, kind])).toEqual([
      ['25th percentile', 'percentile'],
      ['99.5th percentile', 'percentile'],
    ]);
  });

  test('has the R² with the trend line', () => {
    expect(overlayOf(make(), data, ['trend']).overlay!.trend!.label).toMatch(/^Trend, R² 0\.\d\d$/);
  });

  test('has a level range and no trend line over names', () => {
    const named = { columns: [{ name: 'day', type: 'text' }, data.columns[1]!], rows: ['A', 'B', 'C', 'D', 'E'].map((name, i) => [name, data.rows[i]![1]!]) };
    const { band, trend, lines } = overlayOf(make({ type: 'bar' }), named).overlay!;
    expect(band.map(({ x }) => x)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(band.map(({ low }) => low)).size).toBe(1);
    expect([trend, lines.length]).toEqual([null, 2]);
  });
});

test('the chart’s own series stay as they are, but for the rings', () => {
  for (const orientation of ['vertical', 'horizontal'] as const) {
    const { chart, overlay } = overlayOf(make({ type: 'bar' }, { orientation }));
    const series = (from: ReturnType<typeof compileChart>) => from.series as Record<string, unknown>[];
    const plain = series(compileChart(chart, chartThemes.light));
    const drawn = series(compileChart(chart, chartThemes.light, overlay ? [overlay] : []));
    expect(drawn.map(({ type }) => type)).toEqual(['bar', 'custom', 'line', 'line', 'custom']);
    const { markPoint, ...bar } = drawn[0]!;
    const tidy = (value: unknown) => JSON.stringify(value);
    expect(tidy(bar)).toBe(tidy(plain[0]));
    const { coord } = (markPoint as { data: { coord: number[] }[] }).data.at(-1)!;
    const ring = overlay!.rings.at(-1)!;
    expect(coord).toEqual(orientation === 'horizontal' ? [ring.y, ring.x] : [ring.x, ring.y]);
  }
});

test('the tooltip has the range, for the series it’s about', () => {
  const { chart, overlay } = overlayOf(make());
  const tooltip = (dataIndex: number, over = overlay) =>
    (tooltipContent(chart, ['#000'], chartThemes.light, [{ seriesIndex: 0, dataIndex }, { seriesIndex: 1, dataIndex }], over ? [over] : []) as HTMLElement)
      .textContent;
  expect(tooltip(40)).toMatch(/salesRange [\d,]+ to [\d,]+$/);
  expect(tooltip(41, null)).not.toMatch(/Range/);
});

describe('labels', () => {
  type Shape = { type: string; style: { text: string; x: number; y: number; align: 'left' | 'right' } };
  /** The labels that a chart of this size would have, with a plot that starts at 50, 20. */
  function labelsOf(config: SeriesChartConfig, choices: Choices, [width, height]: [number, number]) {
    const { chart, overlay } = overlayOf(config, data, ['trend', 'average', 'median'], choices);
    const { series } = compileChart(chart, chartThemes.light, overlay ? [overlay] : []) as { series: { type: string; renderItem: unknown }[] };
    const { renderItem } = series.at(-1) as { renderItem: (params: object, api: object) => { children: Shape[] } };
    const [xs, ys] = [chart.series[0]!.points.map(({ x }) => x), [0, 9000]];
    const along = (value: number, [from, to]: number[], size: number) => ((value - from!) / (to! - from!)) * size;
    const sideways = config.orientation === 'horizontal';
    const coord = ([a, b]: [number, number]) =>
      sideways
        ? [50 + along(a, ys, width), 20 + along(b, [xs[0]!, xs.at(-1)!], height)]
        : [50 + along(a, [xs[0]!, xs.at(-1)!], width), 20 + height - along(b, ys, height)];
    return renderItem({ coordSys: { x: 50, y: 20, width, height } }, { coord, currentSeriesIndices: () => [0] })
      .children.filter(({ type }) => type === 'text')
      .map(({ style: { text, x, y, align } }) => {
        const size = text.length * 6;
        return { text, y, from: align === 'right' ? x - size : x, to: align === 'right' ? x : x + size };
      });
  }

  test.each([
    [700, 300],
    [240, 300],
    [700, 120],
  ])('are inside a plot of %i by %i, and never over each other', (width, height) => {
    for (const percentiles of [[], [25, 75], [1, 5, 10, 25, 40, 60, 75, 90, 95, 99]]) {
      const labels = labelsOf(make(), { percentiles }, [width, height]);
      // The trend, average, and median come first.
      expect(labels.map(({ text }) => text.split(/[,:]/)[0])).toEqual(expect.arrayContaining(['Trend', 'Average', 'Median']));
      for (const [i, a] of labels.entries()) {
        expect(a.y).toBeGreaterThanOrEqual(20);
        expect(a.y).toBeLessThanOrEqual(20 + height - 16);
        for (const b of labels.slice(i + 1)) {
          expect(Math.abs(a.y - b.y) >= 17.9 || a.to < b.from || b.to < a.from).toBe(true);
        }
      }
    }
  });

  test('are above a horizontal chart, in rows', () => {
    const labels = labelsOf(make({ type: 'bar' }, { orientation: 'horizontal' }), { percentiles: [10, 90] }, [900, 300]);
    const [above, inside] = [labels.filter(({ y }) => y < 20), labels.filter(({ y }) => y >= 20)];
    expect(above).toHaveLength(4);
    expect(inside.map(({ text }) => text)).toEqual([expect.stringMatching(/^Trend/)]);
  });
});

describe('lines on two series', () => {
  const { columns, rows } = data;
  const wide = { columns: [...columns, { name: 'visits', type: 'int8' }], rows: rows.map(([day, y]) => [day!, y!, String(Number(y) + 40)]) };
  type Drawn = { type: string; name: string; z: number; lineStyle: { color: string; type?: unknown }; renderItem: (params: object, api: object) => Group | null };
  type Shape = { type: string; style: { text?: string; stroke?: string; lineDash?: number[]; x: number; y: number; align: string } };
  type Group = { children: Shape[] };

  function drawnWith(more: Partial<SeriesChartConfig> = {}, styles: Overlay['styles'] = {}) {
    const config = make({}, { series: [{ type: 'line', column: 'sales', color: '#c2185b' }, { type: 'line', column: 'visits', color: '#00796b' }], ...more });
    const resolved = resolveChart(config, wide);
    const chart = (resolved.ok ? resolved.value : null) as ResolvedSeriesChart;
    const overlays = [0, 1].map((series) => makeOverlay(chart, testEngine(makeRequest(config, wide, { series })), ['trend', 'average', 'median'], styles)!);
    const { series } = compileChart(chart, chartThemes.light, overlays) as { series: Drawn[] };
    const sideways = config.orientation === 'horizontal';
    const [from, to] = [chart.series[0]!.points[0]!.x, chart.series[0]!.points.at(-1)!.x];
    const coord = ([a, b]: [number, number]) =>
      sideways ? [50 + (a / 9000) * 700, 20 + ((b - from) / (to - from)) * 300] : [50 + ((a - from) / (to - from)) * 700, 320 - (b / 9000) * 300];
    /** Everything over the values, as drawn with these series showing. */
    const marks = (showing: number[]) =>
      series
        .filter(({ type, z }) => type === 'custom' && z === 5)
        .filter(({ name }) => showing.includes(chart.series.findIndex((item) => item.name === name)))
        .map(({ renderItem }) => renderItem({ coordSys: { x: 50, y: 20, width: 700, height: 300 } }, { coord, currentSeriesIndices: () => showing }))
        .flatMap((group) => group?.children ?? []);
    return { series, marks };
  }

  test('are dotted, in a lighter shade of their series’ colors, unless they have their own', () => {
    const trends = ({ series }: { series: Drawn[] }) => series.slice(2).filter(({ type }) => type === 'line').map(({ lineStyle }) => lineStyle);
    const [first, second] = trends(drawnWith());
    expect([first!.color, second!.color]).toEqual([lighterColor('#c2185b', chartThemes.light), lighterColor('#00796b', chartThemes.light)]);
    expect(first!.color).not.toBe('#c2185b');
    expect(first!.type).toEqual([0.5, 5]);
    expect(trends(drawnWith({}, { trend: { color: 'negative', style: 'solid' } }))[0]).toMatchObject({ color: chartThemes.light.negative, type: 'solid' });

    const levels = drawnWith({}, { median: { color: '#000000', style: 'dashed' } }).marks([0, 1]).filter(({ type }) => type === 'line');
    expect(levels.map(({ style }) => style.stroke)).toEqual([first!.color, second!.color, '#000000', '#000000']);
    expect(levels.map(({ style }) => style.lineDash)).toEqual([[0.5, 5], [0.5, 5], [6, 5], [6, 5]]);
  });

  test.each(['vertical', 'horizontal'] as const)('say whose they are, and never cover each other, on a %s chart', (orientation) => {
    const labels = drawnWith({ orientation }).marks([0, 1]).filter(({ type }) => type === 'text').map(({ style }) => style);
    const texts = labels.map(({ text }) => text!);
    for (const label of [/^sales · Trend/, /^visits · Trend/, /^sales · Average/, /^visits · Average/]) {
      expect(texts).toContainEqual(expect.stringMatching(label));
    }
    const boxes = labels.map(({ text, x, y, align }) => {
      const size = text!.length * 6;
      return { y, from: align === 'right' ? x - size : x, to: align === 'right' ? x : x + size };
    });
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        expect(Math.abs(a.y - b.y) >= 17.9 || a.to < b.from || b.to < a.from).toBe(true);
      }
    }
  });

  test('stay when the other series is hidden, whichever it is', () => {
    const { marks } = drawnWith();
    marks([0, 1]);
    for (const [showing, name] of [[0, 'sales'], [1, 'visits']] as const) {
      const texts = marks([showing]).flatMap(({ style }) => style.text ?? []);
      expect(texts).toHaveLength(3);
      expect(texts.every((text) => text.startsWith(name))).toBe(true);
    }
  });
});

test('a lighter color can still be seen on the page', () => {
  for (const theme of Object.values(chartThemes)) {
    for (const color of theme.palette) {
      const line = parseColor(lighterColor(color, theme))!;
      expect(contrast(line, parseColor(theme.surface)!)).toBeGreaterThan(1.85);
    }
  }
});
