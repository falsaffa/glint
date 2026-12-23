import { describe, expect, test } from 'vitest';

import { compileChart } from './compile';
import type { HighlightConfig, SeriesChartConfig } from './config';
import { newHighlight, removeAxis, setHighlightAlong, xValues } from './form/edit';
import { resolveChart, type ChartData, type ResolvedSeriesChart } from './resolve';
import { monthlyOrders, sampleData } from './samples/data';
import { chartThemes } from './theme';
import { tooltipContent } from './tooltip';
import { formatPath, validateConfig } from './validate';

const monthly: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'month' },
  series: [{ type: 'line', column: 'orders' }],
};
const weekly: SeriesChartConfig = {
  version: 1,
  type: 'series',
  x: { column: 'week' },
  series: [{ type: 'bar', column: 'revenue' }],
};
const day = 24 * 60 * 60 * 1000;

function problemsOf(config: unknown): string[] {
  const checked = validateConfig(config);
  return checked.ok ? [] : checked.problems.map(({ path, message }) => `${formatPath(path)}: ${message}`);
}

function chart(config: SeriesChartConfig, data: ChartData = monthlyOrders): ResolvedSeriesChart {
  const checked = validateConfig(config);
  if (!checked.ok) {
    throw new Error(JSON.stringify(checked.problems));
  }
  const result = resolveChart(checked.value, data);
  if (!result.ok || result.value.type !== 'series') {
    throw new Error('not a series chart');
  }
  return result.value;
}

const withHighlights = (config: SeriesChartConfig, ...highlights: HighlightConfig[]) => ({ ...config, highlights });

describe('the config', () => {
  test('takes highlights along X and Y', () => {
    expect(
      problemsOf(
        withHighlights(
          { ...monthly, y: [{ id: 'orders' }] },
          { from: '2026-03-01', to: '2026-04-01', label: 'Promotion', note: 'Off', showLabel: false, color: 'positive' },
          { along: 'y', axis: 'orders', from: 1400, to: 1600 },
        ),
      ),
    ).toEqual([]);
  });

  test('says what is wrong with one', () => {
    const y = { ...monthly, y: [{ id: 'orders', scale: 'log' as const }] };
    expect(
      problemsOf(
        withHighlights(
          y,
          { along: 'y', from: 'low', to: 5 },
          { along: 'y', from: 5, to: 5 },
          { along: 'y', from: 0, to: 5 },
          { along: 'y', axis: 'money', from: 1, to: 2 },
          { from: 'a', to: 'b', axis: 'orders' },
        ),
      ),
    ).toEqual([
      'highlights[0].from: Along Y, this is a number on the axis.',
      'highlights[1].to: This must be greater than "from".',
      "highlights[2].from: A log scale can't show zero or negative values.",
      'highlights[3].axis: There is no Y axis with the ID "money". Choose from: orders.',
      'highlights[4].axis: Only a highlight along Y has an axis. Along X, it covers the whole height.',
    ]);
  });

  test('checks dates and numbers as far as the X axis says', () => {
    const time = { ...monthly, x: { column: 'month', type: 'time' as const } };
    expect(problemsOf(withHighlights(time, { from: 'March', to: 5 }))).toEqual([
      'highlights[0].from: On a time axis, this is a date, such as "2026-03-01".',
      'highlights[0].to: On a time axis, this is a date, such as "2026-03-01".',
    ]);
    expect(problemsOf(withHighlights(monthly, { from: '2026-04-01', to: '2026-03-01' }))).toEqual([
      'highlights[0].to: This comes before "from".',
    ]);
    const numbers = { ...monthly, x: { column: 'n', type: 'number' as const } };
    expect(problemsOf(withHighlights(numbers, { from: 'ten', to: 20 }, { from: '30', to: 20 }))).toEqual([
      'highlights[0].from: On a number axis, this is a number.',
      'highlights[1].to: This comes before "from".',
    ]);
    // Categories can be in any order.
    expect(problemsOf(withHighlights({ ...monthly, x: { column: 'month', type: 'category' } }, { from: 'b', to: 'a' }))).toEqual([]);
  });

  test('takes at most 20', () => {
    const many = Array.from({ length: 21 }, () => ({ from: 'a', to: 'a' }));
    expect(problemsOf({ ...monthly, highlights: many })).toEqual(['highlights: Too big: expected array to have <=20 items']);
  });
});

describe('placing highlights', () => {
  test('along a time axis, cover whole values, halfway to the next ones', () => {
    const { placed } = chart(withHighlights(monthly, { from: '2026-03-01', to: '2026-04-01' })).highlights;
    const [march, april, may] = ['2026-03-01', '2026-04-01', '2026-05-01'].map(Date.parse) as [number, number, number];
    const february = Date.parse('2026-02-01');
    expect(placed).toMatchObject([{ along: 'x', start: (february + march) / 2, end: (april + may) / 2 }]);
  });

  test('at the ends of the data, use the step on the other side', () => {
    const { placed } = chart(withHighlights(monthly, { from: '2025-01-01', to: '2026-06-01' })).highlights;
    expect(placed[0]).toMatchObject({ start: Date.parse('2025-01-01') - (31 * day) / 2, end: Date.parse('2026-06-01') + (31 * day) / 2 });
  });

  test('between values, stay where they are', () => {
    const { placed } = chart(withHighlights(monthly, { from: '2026-03-15', to: '2026-03-20' })).highlights;
    expect(placed[0]).toMatchObject({ start: Date.parse('2026-03-15'), end: Date.parse('2026-03-20') });
  });

  test('in either order', () => {
    const { placed } = chart(withHighlights({ ...monthly, x: { column: 'month', type: 'time' } }, { from: '2026-04-01', to: '2026-04-01' }))
      .highlights;
    expect(placed[0]).toMatchObject({ start: Date.parse('2026-03-16T12:00:00Z'), end: Date.parse('2026-04-16') });
  });

  test('on categories, find them by value, as shown, or as the same date', () => {
    const shown = { ...weekly, x: { column: 'week', format: { type: 'date' as const, pattern: 'MMM D' } } };
    const { placed, hidden } = chart(
      withHighlights(
        shown,
        { from: '2026-01-12', to: '2026-01-26' },
        { from: 'Feb 9', to: 'Feb 9' },
        { from: '2026-03-02T00:00:00', to: '2026-01-05' },
        { from: '2027-01-01', to: 'Never' },
      ),
      sampleData,
    ).highlights;
    expect(placed.map((item) => item.along === 'x' && [item.start, item.end])).toEqual([[1, 3], [5, 5], [0, 8]]);
    expect(hidden).toEqual([{ index: 3, reason: "“2027-01-01” and “Never” aren't in the current result." }]);
  });

  test('outside the data, are hidden, and say why', () => {
    const { placed, hidden } = chart(
      withHighlights(
        { ...monthly, y: [{ id: 'orders', max: 1000 }] },
        { from: '2024-01-01', to: '2024-06-01' },
        { from: '2026-03-01', to: 'soon' },
        { along: 'y', from: 1400, to: 1600 },
        { along: 'y', from: 800, to: 1600 },
      ),
    ).highlights;
    expect(hidden).toEqual([
      { index: 0, reason: 'Not in the current result.' },
      { index: 1, reason: "“soon” isn't a date." },
      { index: 2, reason: "Outside the axis's range." },
    ]);
    expect(placed).toMatchObject([{ index: 3, along: 'y', axis: 0, low: 800, high: 1600 }]);
  });

  test('a zone goes on its own axis', () => {
    const twoAxes = {
      ...monthly,
      y: [{ id: 'orders' }, { id: 'rate' }],
      series: [{ type: 'line' as const, column: 'orders' }, { type: 'line' as const, column: 'orders', axis: 'rate' }],
    };
    expect(chart(withHighlights(twoAxes, { along: 'y', axis: 'rate', from: 1, to: 2 })).highlights.placed).toMatchObject([{ axis: 1 }]);
  });
});

/** What a custom series is given, on a plot from 100 to 900 across and 50 to 450 down, with 10 pixels a step. */
function render(series: { renderItem: (params: unknown, api: unknown) => unknown }, size = 40) {
  const plot = { x: 100, y: 50, width: 800, height: 400 };
  const api = {
    coord: ([x, y]: number[]) => [100 + x! * 10, 450 - y! / 10],
    size: () => [size, size],
  };
  return series.renderItem({ coordSys: plot, dataIndex: 0 }, api) as {
    type: string;
    children?: { type: string; shape: Record<string, number> }[];
    style?: Record<string, unknown>;
  } | null;
}

type Compiled = {
  tooltip: { show: boolean; trigger: string };
  series: { type: string; name: string; z?: number; silent?: boolean; tooltip?: { show: boolean }; data: unknown[]; encode?: unknown; yAxisIndex?: number }[];
};

function compiled(config: SeriesChartConfig, data: ChartData = monthlyOrders): Compiled {
  return compileChart(chart(config, data), chartThemes.light) as unknown as Compiled;
}

const highlightSeries = (options: Compiled) => options.series.filter((series) => series.name.startsWith('highlight:'));

describe('drawing highlights', () => {
  test('draws a band behind the values and a label over them', () => {
    const options = compiled(withHighlights(weekly, { from: '2026-01-12', to: '2026-01-19', label: 'Launch' }), sampleData);
    const [band, label] = highlightSeries(options);
    expect([band!.z, label!.z]).toEqual([1, 5]);
    // Whole slots: categories 1 and 2 are at 110 and 120, and slots are 40 wide.
    const drawn = render(band as never);
    expect(drawn!.children![0]!.shape).toEqual({ x: 90, y: 50, width: 50, height: 400 });
    expect(drawn!.children!.slice(1).map(({ shape }) => shape.x1)).toEqual([90, 140]);
    // The band starts before the plot does, so its label starts where the plot does.
    expect(render(label as never)!.style).toMatchObject({ text: 'Launch', x: 104, y: 54, fill: chartThemes.light.text });
  });

  test('a label runs on past a narrow band, up to the next one', () => {
    const options = compiled(
      withHighlights(weekly, { from: '2026-01-26', to: '2026-01-26', label: 'Launch' }, { from: '2026-03-09', to: '2026-03-09' }),
      sampleData,
    );
    // The first band is from 110 to 150, and the next starts at 170.
    expect(render(highlightSeries(options)[1] as never)!.style).toMatchObject({ x: 114, width: 52 });
  });

  test('a zone is across the plot, and its axis makes room for it', () => {
    const options = compiled(withHighlights(monthly, { along: 'y', from: 2000, to: 2500, label: 'Stretch goal' }));
    const [band, label] = highlightSeries(options);
    expect(band!.data).toEqual([[Date.parse('2025-01-01'), 2000, 2500]]);
    expect(band!.encode).toEqual({ x: 0, y: [1, 2] });
    // 2500 is at 200 down, and 2000 at 250.
    expect(render(band as never)!.children![0]!.shape).toEqual({ x: 100, y: 200, width: 800, height: 50 });
    expect(render(label as never)!.style).toMatchObject({ x: 104, y: 203 });
  });

  test("a zone too thin for its label has it just above", () => {
    const label = highlightSeries(compiled(withHighlights(monthly, { along: 'y', from: 2000, to: 2100, label: 'Target' })))[1];
    // From 240 to 250 down: too thin, so above, at 240 - 18 - 2.
    expect(render(label as never)!.style).toMatchObject({ y: 220 });
  });

  test('a one value highlight is still seen', () => {
    const [band] = highlightSeries(compiled(withHighlights(monthly, { from: '2026-03-15', to: '2026-03-15' })));
    expect(render(band as never)!.children![0]!.shape.width).toBe(6);
  });

  test('without a label, or with it kept to hover, draws only the band', () => {
    const options = compiled(withHighlights(monthly, { from: '2026-03-01', to: '2026-04-01' }, { from: '2026-05-01', to: '2026-05-01', label: 'A', showLabel: false }));
    expect(highlightSeries(options)).toHaveLength(2);
  });

  test('stretches never widen the X axis', () => {
    const [band] = highlightSeries(compiled(withHighlights(monthly, { from: '2025-01-01', to: '2026-06-01' })));
    expect(band!.data).toEqual([[Date.parse('2025-01-01'), Date.parse('2026-06-01'), 1122]]);
  });

  test('with the tooltip listing values, highlights are silent', () => {
    const options = compiled(withHighlights(monthly, { from: '2026-03-01', to: '2026-04-01', note: 'Why' }));
    expect(highlightSeries(options).every((series) => series.silent && series.tooltip?.show === false)).toBe(true);
    expect(options.tooltip).toMatchObject({ show: true, trigger: 'axis' });
  });

  test('with the tooltip off, highlights still explain themselves', () => {
    const highlight = { from: '2026-03-01', to: '2026-04-01', note: 'Why' };
    const off = compiled(withHighlights({ ...monthly, tooltip: { show: false } }, highlight));
    expect(off.tooltip).toMatchObject({ show: true, trigger: 'none' });
    expect(highlightSeries(off)[0]).toMatchObject({ silent: false, tooltip: { show: true, trigger: 'item' } });
    // With nothing to say, the tooltip stays off.
    expect(compiled(withHighlights({ ...monthly, tooltip: { show: false } }, { from: '2026-03-01', to: '2026-04-01' })).tooltip.show).toBe(false);
    expect(compiled({ ...monthly, tooltip: { shared: false } }).tooltip.trigger).toBe('item');
  });

  test('horizontal charts turn the bands too', () => {
    const options = compiled(
      withHighlights({ ...weekly, orientation: 'horizontal' }, { from: '2026-01-12', to: '2026-01-12' }, { along: 'y', from: 20000, to: 30000 }),
      sampleData,
    );
    const [stretch, zone] = highlightSeries(options);
    expect(stretch!.encode).toEqual({ y: [0, 1], x: 2 });
    expect(zone!.encode).toEqual({ y: 0, x: [1, 2] });
  });
});

describe('the tooltip', () => {
  const highlighted = withHighlights(
    { ...weekly, y: [{ id: 'money', format: { type: 'currency', currency: 'USD', decimals: 0 } }] },
    { from: '2026-01-12', to: '2026-01-19', label: 'Launch', note: 'A new site.' },
    { along: 'y', from: 15000, to: 20000, label: 'Target', note: 'Where it should be.' },
    { along: 'y', from: 0, to: 100000, label: 'Anything' },
  );
  const rows = (dataIndex: number) =>
    [...(tooltipContent(chart(highlighted, sampleData), ['#000'], chartThemes.light, [{ seriesIndex: 0, dataIndex }]) as HTMLElement).children].map(
      (node) => node.textContent,
    );

  test('starts with the stretches there, and names the zones a value is in', () => {
    expect(rows(1)).toEqual(['LaunchA new site.', 'Jan 12, 2026', '$19,641revenue· Target· Anything', 'TargetWhere it should be.']);
  });

  test('says nothing more elsewhere than the zones', () => {
    expect(rows(5)).toEqual(['Feb 9, 2026', '$24,120revenue· Anything']);
  });
});

describe('the form', () => {
  test('offers the X values in order', () => {
    expect(xValues(monthly, monthlyOrders).slice(0, 2)).toEqual(['2025-01-01', '2025-02-01']);
    expect(newHighlight(monthly, monthlyOrders)).toEqual({ from: '2026-06-01', to: '2026-06-01' });
  });

  test('turning one to run along Y gives it the middle third of the values', () => {
    const config = withHighlights(monthly, { from: '2026-03-01', to: '2026-04-01', label: 'A' });
    const zone = setHighlightAlong(config, monthlyOrders, 0, 'y');
    // Orders run from 1,086 to 1,736.
    expect(zone.highlights).toEqual([{ along: 'y', from: 1300, to: 1520, label: 'A' }]);
    expect(setHighlightAlong(zone, monthlyOrders, 0, 'x').highlights).toEqual([{ from: '2026-06-01', to: '2026-06-01', label: 'A' }]);
  });

  test('a zone moves to the axis that stays', () => {
    const config = withHighlights(
      { ...monthly, y: [{ id: 'orders' }, { id: 'rate' }] },
      { along: 'y', axis: 'rate', from: 1, to: 2 },
    );
    expect(removeAxis(config, 1).highlights).toEqual([{ along: 'y', from: 1, to: 2 }]);
  });
});
