import { describe, expect, test } from 'vitest';

import { labelStep, placeOnChart, type ChartPlace, type RawPointer } from './compile';
import type { HighlightConfig, SeriesChartConfig } from './config';
import { xValues } from './form/edit';
import { highlightAt, readDrag, roundTo } from './marking';
import { resolveChart, type ChartData, type ResolvedSeriesChart } from './resolve';
import { monthlyOrders, sampleData } from './samples/data';
import { validateConfig } from './validate';

const monthly: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'month' },
  series: [{ type: 'line', column: 'orders' }],
};
const weekly: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'week', type: 'category' },
  series: [{ type: 'bar', column: 'revenue' }],
};
const twoAxes: SeriesChartConfig = {
  ...weekly,
  y: [{ id: 'money' }, { id: 'rate' }],
  series: [
    { type: 'bar', column: 'revenue', axis: 'money' },
    { type: 'line', column: 'conversion_rate', axis: 'rate' },
  ],
};

function chart(config: SeriesChartConfig, data: ChartData): ResolvedSeriesChart {
  const checked = validateConfig(config);
  const result = checked.ok ? resolveChart(checked.value, data) : null;
  if (!result?.ok || result.value.type !== 'series') {
    throw new Error('not a series chart');
  }
  return result.value;
}

const plot = { x: 100, y: 50, width: 800, height: 400 };
/** A place on a chart, at a pixel, with an X value and a value on each Y axis. */
const place = (pixel: [number, number], x: number, y: number[], steps: (number | null)[] = [10_000]): ChartPlace => ({
  pixel,
  client: pixel,
  plot,
  inPlot: true,
  x,
  y,
  ySteps: steps,
});

describe('a drag', () => {
  const months = chart(monthly, monthlyOrders);
  const values = xValues(monthly, monthlyOrders);
  const march = Date.UTC(2026, 2, 1);
  const april = Date.UTC(2026, 3, 1);

  test('sideways marks the whole values it crosses, in either direction', () => {
    const marked = readDrag(months, values, {
      start: place([600, 200], april + 3 * 86_400_000, [1500]),
      end: place([500, 210], march - 2 * 86_400_000, [1450]),
    });
    expect(marked.along).toBe('x');
    expect(marked.x).toEqual({ from: '2026-03-01', to: '2026-04-01' });
  });

  test('up or down marks a zone, in round numbers', () => {
    const marked = readDrag(months, values, {
      start: place([500, 300], march, [1_391.7], [200]),
      end: place([505, 150], march, [1_617.2], [200]),
    });
    expect(marked.along).toBe('y');
    // A tenth of the step between the axis's labels.
    expect(marked.y).toEqual({ along: 'y', from: 1_400, to: 1_620 });
  });

  test('a click marks the one value under it', () => {
    const at = place([500, 300], march + 86_400_000, [1500]);
    const marked = readDrag(months, values, { start: at, end: at });
    expect(marked.along).toBe('x');
    expect(marked.x).toEqual({ from: '2026-03-01', to: '2026-03-01' });
  });

  test('a zone is never empty', () => {
    const marked = readDrag(months, values, {
      start: place([500, 300], march, [1_501], [200]),
      end: place([500, 280], march, [1_509], [200]),
    });
    expect(marked.y).toEqual({ along: 'y', from: 1_500, to: 1_520 });
  });

  test('on a log scale, rounds to two figures', () => {
    const marked = readDrag(months, values, {
      start: place([500, 300], march, [1_234], [null]),
      end: place([500, 100], march, [5_678], [null]),
    });
    expect(marked.y).toEqual({ along: 'y', from: 1_200, to: 5_700 });
  });

  test('on categories, takes the values as the database printed them', () => {
    const weeks = chart(weekly, sampleData);
    const marked = readDrag(weeks, xValues(weekly, sampleData), {
      start: place([300, 200], 2, [0]),
      end: place([200, 200], 99, [0]),
    });
    expect(marked.x).toEqual({ from: '2026-01-19', to: weeks.x.type === 'category' ? weeks.x.texts.at(-1) : '' });
  });

  test('on a horizontal chart, up or down marks along X', () => {
    const horizontal = chart({ ...weekly, orientation: 'horizontal' }, sampleData);
    const marked = readDrag(horizontal, [], { start: place([400, 100], 1, [0]), end: place([405, 300], 4, [0]) });
    expect(marked.along).toBe('x');
    expect(marked.x).toEqual({ from: '2026-01-12', to: '2026-02-02' });
    expect(readDrag(horizontal, [], { start: place([200, 100], 1, [0]), end: place([600, 110], 1, [0]) }).along).toBe('y');
  });

  test('on two axes, marks on the one on the side it started', () => {
    const two = chart(twoAxes, sampleData);
    const steps = [10_000, 0.005];
    const right = readDrag(two, [], { start: place([800, 300], 1, [10_000, 0.021], steps), end: place([800, 100], 1, [30_000, 0.032], steps) });
    expect(right.y).toEqual({ along: 'y', axis: 'rate', from: 0.021, to: 0.032 });
    const left = readDrag(two, [], { start: place([200, 300], 1, [10_000, 0.021], steps), end: place([200, 100], 1, [30_000, 0.032], steps) });
    expect(left.y).toEqual({ along: 'y', from: 10_000, to: 30_000 });
    // Unless the axes are on the other sides.
    const swapped = chart({ ...twoAxes, y: [{ id: 'money', position: 'right' }, { id: 'rate', position: 'left' }] }, sampleData);
    expect(readDrag(swapped, [], { start: place([200, 300], 1, [10_000, 0.021], steps), end: place([200, 100], 1, [30_000, 0.032], steps) }).y).toEqual({
      along: 'y',
      axis: 'rate',
      from: 0.021,
      to: 0.032,
    });
  });
});

describe('a click', () => {
  const highlights: HighlightConfig[] = [
    { from: '2026-01-19', to: '2026-02-02', label: 'Launch' },
    { along: 'y', from: 20_000, to: 25_000, label: 'Goal' },
    { from: '2026-01-26', to: '2026-01-26', label: 'Outage' },
  ];
  const weeks = chart({ ...weekly, highlights }, sampleData);

  test('opens the highlight drawn on top', () => {
    // The outage is on top of the launch, and the goal across both.
    expect(highlightAt(weeks, place([300, 200], 3, [22_000]))).toBe(2);
    expect(highlightAt(weeks, place([300, 200], 2, [22_000]))).toBe(1);
    expect(highlightAt(weeks, place([300, 200], 2, [30_000]))).toBe(0);
    expect(highlightAt(weeks, place([300, 200], 8, [30_000]))).toBeNull();
  });

  test('outside the plot opens nothing', () => {
    expect(highlightAt(weeks, { ...place([50, 200], 3, [22_000]), inPlot: false })).toBeNull();
  });
});

describe('the pointer', () => {
  const raw = (over: Partial<RawPointer>): RawPointer => ({
    pixel: [300, 200],
    client: [310, 260],
    plot,
    xAxes: [2.2],
    yAxes: [21_000, 0.024],
    xRanges: [[-0.5, 21.5]],
    yRanges: [
      [0, 40_000],
      [0.018, 0.036],
    ],
    ...over,
  });

  test('is read on the chart’s own axes', () => {
    const at = placeOnChart(chart(twoAxes, sampleData), raw({}));
    expect(at).toMatchObject({ x: 2, y: [21_000, 0.024], ySteps: [10_000, 0.003], inPlot: true });
  });

  test('swaps the axes of a horizontal chart', () => {
    const horizontal = chart({ ...weekly, orientation: 'horizontal' }, sampleData);
    const at = placeOnChart(horizontal, raw({ xAxes: [21_000], yAxes: [4.4], xRanges: [[0, 40_000]], yRanges: [[21.5, -0.5]] }));
    expect(at).toMatchObject({ x: 4, y: [21_000], ySteps: [10_000] });
  });

  test('has no step on a log scale', () => {
    const log = chart({ ...weekly, y: [{ id: 'money', scale: 'log' }] }, sampleData);
    expect(placeOnChart(log, raw({}))?.ySteps).toEqual([null]);
  });
});

test('label steps are as ECharts picks them', () => {
  expect(labelStep(40_000)).toBe(10_000);
  expect(labelStep(1_000)).toBe(200);
  expect(labelStep(0.018)).toBe(0.003);
  expect(labelStep(0)).toBeNull();
  expect(roundTo(0.1 + 0.2, 0.1)).toBe(0.3);
});
