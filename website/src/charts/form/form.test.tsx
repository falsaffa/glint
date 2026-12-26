import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';

import { dailySales } from '../analyze/dailySales';
import { AnalyzePanel } from '../analyze/AnalyzePanel';
import { analyzeControls } from '../analyze/kept';
import { checkoutTest, sampleData } from '../samples/data';
import {
  chartJsonSchema,
  type AbTestChartConfig,
  type ChartConfig,
  type DistributionChartConfig,
  type MatrixChartConfig,
  type SeriesChartConfig,
  type TableChartConfig,
  type TreemapChartConfig,
} from '../config';
import type { JsonSchema } from '../jsonSchema';
import { resolveChart } from '../resolve';
import { chartThemes } from '../theme';
import { validateConfig } from '../validate';
import { ChartForm } from './ChartForm';
import { addAxis, addSeries, addStep, changeType, removeAxis, removeItem, setSeriesSide, setValue, tidyAbTest } from './edit';

vi.mock('../analyze/engine', async (original) => ({
  ...(await original<typeof import('../analyze/engine')>()),
  loadEngine: async () => (await import('../analyze/testEngine')).testEngine,
}));

const base: SeriesChartConfig = { version: 1, type: 'series', x: { column: 'week' }, series: [{ type: 'bar', column: 'revenue' }] };

const twoAxes: SeriesChartConfig = {
  ...base,
  y: [{ id: 'money' }, { id: 'rate' }],
  series: [
    { type: 'bar', column: 'revenue' },
    { type: 'line', column: 'conversion_rate', axis: 'rate' },
  ],
  referenceLines: [{ value: 1, axis: 'rate' }],
  highlights: [
    { from: '2026-01-05', to: '2026-01-12', label: 'Launch', showLabel: false, note: 'A new site.', color: 'red' },
    { along: 'y', axis: 'rate', from: 0.02, to: 0.03 },
  ],
};

describe('changing a config', () => {
  test('keeps everything else, and drops what becomes empty', () => {
    const config: SeriesChartConfig = { ...base, series: [{ type: 'line', column: 'revenue', line: { area: true }, missing: 'zero' }] };
    expect(setValue(config, ['series', 0, 'line', 'area'], undefined).series).toEqual([
      { type: 'line', column: 'revenue', missing: 'zero' },
    ]);
    expect(config.series[0]!.line).toEqual({ area: true });
  });

  test('drops settings that belong to the other chart type', () => {
    const config: SeriesChartConfig = { ...base, series: [{ type: 'bar', column: 'revenue', bar: { width: 9 }, name: 'A' }] };
    expect(setValue(config, ['series', 0, 'type'], 'line').series).toEqual([{ type: 'line', column: 'revenue', name: 'A' }]);
  });

  test('forgets names and colors when splitting by another column', () => {
    const split = { column: 'quarter', names: { Q1: 'First' } };
    const config: SeriesChartConfig = { ...base, series: [{ type: 'bar', column: 'revenue', splitBy: split }] };
    expect(setValue(config, ['series', 0, 'splitBy', 'column'], 'week').series[0]!.splitBy).toEqual({ column: 'week' });
    expect(setValue(config, ['series', 0, 'splitBy', 'column'], undefined).series).toEqual(base.series);
  });

  test('creates the axis and title when first needed, and removes them again', () => {
    const labeled = setValue(base, ['y', 0, 'label'], 'Revenue');
    expect(labeled.y).toEqual([{ id: 'axis1', label: 'Revenue' }]);
    expect(setValue(labeled, ['y', 0, 'label'], undefined)).toEqual(base);
    const subtitled = setValue(base, ['title', 'subtitle'], 'Weekly');
    expect(validateConfig(subtitled).ok).toBe(true);
    expect(setValue(subtitled, ['title', 'subtitle'], undefined)).toEqual(base);
  });

  test('moves everything off an axis that is removed', () => {
    const next = removeAxis(twoAxes, 1);
    expect(validateConfig(next).ok).toBe(true);
    expect(next.y).toBeUndefined();
    expect(next.series[1]).not.toHaveProperty('axis');
    expect(next.referenceLines).toEqual([{ value: 1 }]);
  });

  test('adds parts that work straight away', () => {
    const config = addAxis(addSeries(base, sampleData));
    expect(config.series[1]).toEqual({ type: 'bar', column: 'week_of_quarter' });
    const valid = validateConfig(config);
    expect(valid.ok && resolveChart(valid.value, sampleData).ok).toBe(true);
  });

  test('puts a series on the right axis, adding it, and takes it away when nothing uses it', () => {
    const two: SeriesChartConfig = { ...base, series: [...base.series, { type: 'line', column: 'conversion_rate' }] };
    const right = setSeriesSide(two, 1, 'right');
    expect(right.y).toEqual([{ id: 'axis1' }, { id: 'axis2', position: 'right' }]);
    expect(right.series[1]).toEqual({ type: 'line', column: 'conversion_rate', axis: 'axis2' });
    expect(validateConfig(right).ok).toBe(true);
    // Back on the left, the empty right axis goes away.
    expect(setSeriesSide(right, 1, 'left')).toEqual(two);

    // With everything on the right, the right axis is the only one, and stays on the right.
    const allRight = setSeriesSide(right, 0, 'right');
    expect(allRight.y).toEqual([{ id: 'axis2', position: 'right' }]);
    expect(allRight.series).toEqual(two.series);
    expect(setSeriesSide(allRight, 0, 'left').series[0]).toEqual({ type: 'bar', column: 'revenue', axis: 'axis1' });

    // An axis with settings of its own stays, even with nothing on it.
    const labeled = setValue(right, ['y', 1, 'label'], 'Rate');
    expect(setSeriesSide(labeled, 1, 'left').y).toHaveLength(2);
  });

  test('keeps only the treemap settings that work with groups, or without them', () => {
    const plain: TreemapChartConfig = {
      version: 1,
      type: 'treemap',
      tiles: { column: 'week' },
      value: { column: 'revenue' },
      color: 'red',
    };
    const grouped = setValue(plain, ['groupBy', 'column'], 'quarter');
    expect(grouped).not.toHaveProperty('color');
    const styled = { ...grouped, colors: ['red'], legend: { show: true }, groupBy: { column: 'quarter', names: { Q1: 'A' } } };
    expect(validateConfig(styled).ok).toBe(true);
    const other = setValue(styled, ['groupBy', 'column'], 'week');
    expect(other).toMatchObject({ groupBy: { column: 'week' }, colors: ['red'], legend: { show: true } });
    expect(other.groupBy).not.toHaveProperty('names');
    const ungrouped = setValue(styled, ['groupBy', 'column'], undefined);
    expect(ungrouped).toEqual({ version: 1, type: 'treemap', tiles: plain.tiles, value: plain.value });
  });

  test('removes a list along with its last item', () => {
    expect(removeItem({ ...base, colors: ['red'] }, 'colors', 0)).toEqual(base);
  });
});

/** Shows the form, and reports the config it has produced. */
function show<T extends ChartConfig>(initial: T, data = sampleData) {
  const latest = { config: initial };
  function Harness() {
    const [config, setConfig] = useState<ChartConfig>(initial);
    const checked = validateConfig(config);
    return (
      <ChartForm
        config={config}
        data={data}
        problems={checked.ok ? [] : checked.problems}
        onChange={(next) => {
          latest.config = next as T;
          setConfig(next);
        }}
      />
    );
  }
  const { container } = render(
    // Closed sections render later by default, which a test can't wait for.
    <MantineProvider env="test" theme={{ components: { Accordion: { defaultProps: { keepMountedMode: 'display-none' } } } }}>
      <Harness />
    </MantineProvider>,
  );
  return { latest, container };
}

const field = (container: HTMLElement, path: string) => container.querySelector<HTMLInputElement>(`[data-path="${path}"]`)!;

test('what Analyze keeps stays with its series', () => {
  const analysis = { series: 1, group: 'Q1', show: ['range' as const] };
  const config: SeriesChartConfig = {
    ...base,
    series: [base.series[0]!, { type: 'bar', column: 'revenue', splitBy: { column: 'quarter' } }],
    analysis,
  };
  expect(removeItem(config, 'series', 0).analysis).toEqual({ ...analysis, series: 0 });
  expect(removeItem(config, 'series', 1)).not.toHaveProperty('analysis');
  // Another column has other groups.
  expect(setValue(config, ['series', 1, 'splitBy', 'column'], 'week').analysis).toEqual({ series: 1, show: ['range'] });
  expect(setValue(config, ['series', 0, 'splitBy', 'column'], 'week').analysis).toEqual(analysis);

  // The same goes for lines on several.
  const others = [{ series: 0, show: ['trend' as const] }, { series: 1, group: 'Q2', show: ['trend' as const] }];
  const several: SeriesChartConfig = { ...config, analysis: { ...analysis, leaveOutLast: true, others } };
  expect(removeItem(several, 'series', 1).analysis).toEqual({ ...others[0], leaveOutLast: true });
  expect(removeItem(several, 'series', 0).analysis).toEqual({ ...analysis, series: 0, leaveOutLast: true, others: [{ ...others[1], series: 0 }] });
  expect(setValue(several, ['series', 1, 'splitBy', 'column'], 'week').analysis).toEqual({
    series: 1,
    show: ['range'],
    leaveOutLast: true,
    others: [others[0]],
  });
});

describe('the form', () => {
  test('has a field for every setting in the format', async () => {
    const everything: string[] = [];
    const walk = (schema: JsonSchema, path: string[]) => {
      const choices = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
      choices.forEach((choice) => walk(choice, path));
      Object.entries(schema.properties ?? {}).forEach(([name, child]) => walk(child, [...path, name]));
      if (schema.items) {
        walk(schema.items, [...path, '*']);
      }
      if (typeof schema.additionalProperties === 'object') {
        walk(schema.additionalProperties, [...path, '*']);
      }
      if (choices.length === 0 && !schema.properties && !schema.items && typeof schema.additionalProperties !== 'object') {
        everything.push(path.join('.'));
      }
    };
    walk(chartJsonSchema() as JsonSchema, []);

    const number = { type: 'number' } as const;
    const formats = [number, { type: 'currency', currency: 'USD' }, { type: 'percent' }] as const;
    const configs: ChartConfig[] = [
      ...formats.map((format): ChartConfig => ({
        ...twoAxes,
        title: { text: 'A' },
        colors: ['red'],
        x: { column: 'week', format },
        y: [{ id: 'money', format }, { id: 'rate' }],
        series: [
          { type: 'bar', column: 'revenue', labels: { show: true, format } },
          { type: 'line', column: 'revenue', splitBy: { column: 'quarter' } },
        ],
      })),
      { ...base, x: { column: 'week', format: { type: 'date', pattern: 'YYYY' } } },
      ...formats.map((format): ChartConfig => ({
        version: 1,
        type: 'pie',
        title: { text: 'A' },
        colors: ['red'],
        slices: { column: 'quarter' },
        value: { column: 'revenue', format },
      })),
      // The pies already show every value format.
      {
        version: 1,
        type: 'treemap',
        title: { text: 'A' },
        legend: { show: true },
        tiles: { column: 'quarter', names: { Q1: 'First' } },
        value: { column: 'revenue' },
        groupBy: { column: 'quarter', names: { Q1: 'First' }, colors: { Q1: 'red' } },
        labels: { show: true, content: 'name' },
        colors: ['red'],
        tooltip: { show: false },
      },
      { version: 1, type: 'treemap', tiles: { column: 'quarter' }, value: { column: 'revenue' }, color: 'red' },
      ...formats.map((format): ChartConfig => ({
        version: 1,
        type: 'scatter',
        title: { text: 'A' },
        colors: ['red'],
        legend: { show: true },
        x: { column: 'revenue', label: 'A', scale: 'log', min: 1, max: 9, gridLines: false, format },
        y: { column: 'new_customers', label: 'B', scale: 'linear', min: 1, max: 9, gridLines: false, format },
        size: { column: 'returning_customers', label: 'C', format },
        colorBy: { column: 'quarter', names: { Q1: 'First' }, colors: { Q1: 'red' } },
        pointName: 'week',
        tooltip: { show: false },
      })),
      {
        version: 1,
        type: 'scatter',
        x: { column: 'week', format: { type: 'date', pattern: 'YYYY' } },
        y: { column: 'revenue' },
        color: 'red',
      },
      ...formats.map((format): ChartConfig => ({
        version: 1,
        type: 'funnel',
        title: { text: 'A' },
        stages: { column: 'quarter', names: { Q1: 'First' }, colors: { Q1: 'red' } },
        value: { column: 'revenue', format },
        sort: 'descending',
        labels: { show: true, percent: 'previous' },
        color: 'red',
        tooltip: { show: false },
      })),
      ...formats.flatMap((format, i): ChartConfig[] => [
        {
          version: 1,
          type: 'distribution',
          title: { text: 'A' },
          values: { column: 'revenue', label: 'A', format },
          counts: { column: 'new_customers' },
          bins: i === 0 ? { by: 'width', width: 5, from: 1, to: 9 } : { by: 'count', count: 5 },
          markers: { median: true, percentiles: [90], average: true },
          measure: 'count',
          labels: { show: true },
          color: 'red',
          tooltip: { show: false },
        },
        { version: 1, type: 'distribution', values: { column: 'quarter' }, sort: 'descending' },
      ]),
      ...[...formats, { type: 'date', pattern: 'YYYY' } as const].map((format): ChartConfig => ({
        version: 1,
        type: 'table',
        title: { text: 'A' },
        columns: [
          {
            column: format.type === 'date' ? 'week' : 'revenue',
            heading: 'A',
            format,
            align: 'center',
            width: 90,
            shade: { color: 'red' },
          },
        ],
        colorRules: [
          { column: 'quarter', test: 'contains', value: 'Q', background: 'red' },
          { column: 'revenue', test: 'between', number: 1, to: 2, textColor: 'blue', scope: 'row' },
        ],
        sort: { column: format.type === 'date' ? 'week' : 'revenue', direction: 'descending' },
        rowsPerPage: 100,
      })),
      ...formats.map((format): ChartConfig => ({
        version: 1,
        type: 'matrix',
        title: { text: 'A' },
        rows: { column: 'quarter', label: 'A', sort: 'name' },
        columns: { column: 'week_of_quarter', label: 'B', sort: 'total' },
        value: { column: 'revenue', label: 'C', format },
        summary: 'sum',
        totals: true,
        shading: { show: true, color: 'red' },
      })),
      {
        version: 1,
        type: 'matrix',
        rows: { column: 'quarter' },
        columns: { column: 'week_of_quarter' },
        value: { column: 'revenue' },
        shading: { scale: 'positive-negative', middle: 9, better: 'lower' },
      },
      {
        version: 1,
        type: 'table',
        columns: [{ column: 'revenue', shade: { scale: 'positive-negative', middle: 9, better: 'lower' } }],
      },
      ...formats.map((format): ChartConfig => ({
        version: 1,
        type: 'number',
        title: { text: 'A' },
        value: { column: 'revenue', label: 'A', format },
        over: { column: 'week' },
        compare: { with: 'column', column: 'new_customers', label: 'B', show: 'both', good: 'up' },
        history: { last: 12, color: 'red' },
      })),
      {
        version: 1,
        type: 'ab-test',
        title: { text: 'A' },
        groups: { column: 'quarter', control: 'Q1', names: { Q1: 'First' }, colors: { Q1: 'red' } },
        steps: [{ column: 'returning_customers', label: 'All' }, { column: 'new_customers' }],
        goal: 'new_customers',
        layout: 'funnels',
        test: { show: 'higher-by', margin: 1, confidence: 97, detect: 1, power: 90, correct: false },
        tooltip: { show: false },
      },
    ];
    const shown = new Set(
      configs.flatMap((config) => {
        const { container } = show(config);
        return [...container.querySelectorAll('[data-path]')].map((item) =>
          item.getAttribute('data-path')!.replace(/\.(names|colors)\.Q\d$/, '.$1.*'),
        );
      }),
    );

    // What Analyze keeps on the chart is chosen there. Finding its fields is quick without the forms around.
    cleanup();
    const { columns, rows } = dailySales({ days: 98 });
    const analyzed: ChartConfig = {
      version: 1,
      type: 'series',
      x: { column: 'day' },
      series: [
        { type: 'line', column: 'sales', splitBy: { column: 'shop' } },
        { type: 'line', column: 'sales' },
      ],
      analysis: {
        series: 0,
        group: 'East',
        confidence: 99,
        percentiles: [25],
        leaveOutLast: true,
        show: ['trend', 'average', 'median'],
        others: [{ series: 1, percentiles: [25], show: ['trend', 'average', 'median'] }],
      },
    };
    render(
      <MantineProvider env="test">
        <AnalyzePanel
          config={analyzed}
          data={{ columns: [...columns, { name: 'shop', type: 'text' }], rows: rows.map((row) => [...row, 'East']) }}
          {...analyzeControls(analyzed, null, () => {}, () => {})}
        />
      </MantineProvider>,
    );
    await screen.findByRole('switch', { name: /^Keep on the chart/ });
    const collect = () => document.querySelectorAll('[data-path]').forEach((item) => shown.add(item.getAttribute('data-path')!));
    const collectAll = async () => {
      for (const name of ['Trend line', 'Average', 'Median', 'Percentiles']) {
        fireEvent.click(await screen.findByRole('button', { name: `Color and style of ${name}` }));
        await screen.findByRole('dialog', { name: `Color and style of ${name}` });
        collect();
      }
    };
    await collectAll();
    // The others are chosen with the same fields, after choosing their series.
    const menu = document.querySelector<HTMLElement>('input[data-path="analysis.series"]')!;
    fireEvent.click(menu);
    fireEvent.click(await screen.findByRole('option', { name: 'sales' }));
    await collectAll();
    ['series', 'group'].forEach((path) => shown.add(`analysis.others.*.${path}`));

    // The version is fixed, the form looks after axis IDs by itself, and counting missing dates no longer does anything.
    const managed = ['version', 'y.*.id', 'analysis.missingDates'];
    expect(everything.length).toBeGreaterThan(40);
    expect(everything.filter((path) => !shown.has(path) && !managed.includes(path))).toEqual([]);
    // It renders the form for every chart type, which takes nearly 5 seconds alone.
  }, 20_000);

  test('changes the config, and removes settings at their default', () => {
    const { latest, container } = show(base);
    fireEvent.change(field(container, 'title.text'), { target: { value: 'Sales' } });
    expect(latest.config.title).toEqual({ text: 'Sales' });
    fireEvent.click(field(container, 'zoom'));
    expect(latest.config.zoom).toBe(true);
    fireEvent.click(field(container, 'zoom'));
    expect(latest.config).not.toHaveProperty('zoom');
  });

  test('adds a highlight over the latest week, and turns it into a zone', () => {
    const { latest, container } = show(base);
    fireEvent.click(screen.getByRole('button', { name: 'Add a highlight', hidden: true }));
    expect((latest.config as SeriesChartConfig).highlights).toEqual([{ from: '2026-06-08', to: '2026-06-08' }]);
    expect(field(container, 'highlights.*.from').value).toBe('2026-06-08');

    fireEvent.change(field(container, 'highlights.*.label'), { target: { value: 'Launch' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Along Y, a zone', hidden: true }));
    // The middle third of the revenue, from $17,980 to $37,405.
    expect((latest.config as SeriesChartConfig).highlights).toEqual([{ along: 'y', from: 24000, to: 31000, label: 'Launch' }]);
    expect(field(container, 'highlights.*.from').value).toBe('24,000');
    fireEvent.click(screen.getByRole('button', { name: 'Remove highlight 1', hidden: true }));
    expect(latest.config).not.toHaveProperty('highlights');
  });

  test('says when the result has no room for a highlight', () => {
    show({ ...base, highlights: [{ from: '2025-01-05', to: '2025-01-05', label: 'Last year' }] });
    expect(screen.getByText("“2025-01-05” isn't in the current result.")).toBeTruthy();
  });

  test('shows the fields that fit the chart type', () => {
    const { latest, container } = show(base);
    expect(field(container, 'series.*.line.curve')).toBeNull();
    fireEvent.click(within(field(container, 'series.*.type')).getByLabelText('Line'));
    expect(latest.config.series[0]!.type).toBe('line');
    expect(field(container, 'series.*.line.curve')).not.toBeNull();
    expect(field(container, 'series.*.bar.width')).toBeNull();
  });

  test.each(['bar', 'line'] as const)('formats the values of a %s without writing them on the chart', (type) => {
    const plain = show({ ...base, series: [{ type, column: 'revenue' }] });
    expect(field(plain.container, 'series.*.labels.format.type').value).toBe('Automatic');

    const { latest, container } = show<SeriesChartConfig>({
      ...base,
      series: [{ type, column: 'revenue', labels: { format: { type: 'currency', currency: 'USD' } } }],
    });
    expect(field(container, 'series.*.labels.format.type').value).toBe('Currency');
    fireEvent.change(field(container, 'series.*.labels.format.currency'), { target: { value: 'EUR' } });
    expect(latest.config.series[0]!.labels).toEqual({ format: { type: 'currency', currency: 'EUR' } });
  });

  test('switches a series between the left and right axes', () => {
    const { latest, container } = show({ ...base, series: [...base.series, { type: 'line', column: 'conversion_rate' }] });
    const axisSwitch = () => container.querySelectorAll<HTMLElement>('[data-path="series.*.axis"]')[1]!;
    fireEvent.click(within(axisSwitch()).getByLabelText('Right axis'));
    expect(latest.config.series[1]!.axis).toBe('axis2');
    expect(screen.getByText('Y axes')).toBeTruthy();
    fireEvent.click(within(axisSwitch()).getByLabelText('Left axis'));
    expect(latest.config).not.toHaveProperty('y');
  });

  test('pictures each series in the colors and shape it is drawn with', () => {
    show({
      ...base,
      series: [
        { type: 'bar', column: 'revenue', splitBy: { column: 'quarter' } },
        { type: 'line', column: 'conversion_rate', color: 'teal' },
        { type: 'line', column: 'new_customers' },
      ],
    });
    const [split, line, after] = screen.getAllByTestId('series-swatch');
    const { palette } = chartThemes.light;
    // The split series has a color for each quarter, so the series after it starts further along.
    expect([...split!.querySelectorAll('rect')].map((bar) => bar.getAttribute('fill'))).toEqual([
      palette[0],
      palette[1],
      palette[0],
    ]);
    expect(line!.querySelector('polyline')!.getAttribute('stroke')).toBe('teal');
    expect(after!.querySelector('polyline')!.getAttribute('stroke')).toBe(palette[3]);
  });

  test('starts custom colors from the default ones', () => {
    const { latest, container } = show(base);
    expect(field(container, 'colors.*')).toBeNull();
    fireEvent.click(screen.getByLabelText('Custom'));
    expect(latest.config.colors).toEqual(chartThemes.light.palette);
    expect(container.querySelectorAll('[data-path="colors.*"]')).toHaveLength(8);
    fireEvent.click(screen.getByLabelText('Default'));
    expect(latest.config).toEqual(base);
  });

  test('offers the positive and negative colors by name', async () => {
    const { latest } = show({ version: 1, type: 'funnel', stages: { column: 'quarter' }, value: { column: 'revenue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Good or bad color for Color of every stage', hidden: true }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Negative', hidden: true }));
    expect(latest.config).toHaveProperty('color', 'negative');
  });

  test('switches the type of chart, keeping what carries over', () => {
    const { latest } = show({ ...base, title: { text: 'Sales' } });
    const choose = (label: string) => {
      fireEvent.click(screen.getByRole('button', { name: /^Chart type:/ }));
      const picker = screen.getByRole('dialog', { name: 'Choose a chart type' });
      fireEvent.click(within(picker).getByRole('radio', { name: label }));
      expect(screen.queryByRole('dialog', { name: 'Choose a chart type' })).toBeNull();
    };
    // The card says what the chart is now.
    expect(screen.getByRole('button', { name: 'Chart type: Bar and line. Change' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Chart type:/ }));
    const picker = screen.getByRole('dialog', { name: 'Choose a chart type' });
    // The current type is chosen, and each type has a picture and says what it's for.
    expect(within(picker).getByRole('radio', { name: 'Bar and line' }).getAttribute('aria-checked')).toBe('true');
    expect(within(picker).getByText('Show how parts make up a whole.')).toBeTruthy();
    expect(within(picker).getByTestId('picture-pie')).toBeTruthy();
    fireEvent.click(within(picker).getByRole('button', { name: 'Close' }));
    expect(latest.config.type).toBe('series');
    choose('Pie');
    expect(latest.config).toEqual({
      version: 1,
      type: 'pie',
      title: { text: 'Sales' },
      slices: { column: 'week' },
      value: { column: 'revenue' },
    });
    expect(validateConfig(latest.config).ok).toBe(true);
    choose('Treemap');
    expect(latest.config).toEqual({
      version: 1,
      type: 'treemap',
      title: { text: 'Sales' },
      tiles: { column: 'week' },
      value: { column: 'revenue' },
    });
    expect(validateConfig(latest.config).ok).toBe(true);
    choose('Bar and line');
    expect(latest.config).toEqual({ ...base, title: { text: 'Sales' } });
    choose('Funnel');
    expect(latest.config).toEqual({
      version: 1,
      type: 'funnel',
      title: { text: 'Sales' },
      stages: { column: 'week' },
      value: { column: 'revenue' },
    });
    expect(validateConfig(latest.config).ok).toBe(true);
    choose('Scatter');
    expect(latest.config).toEqual({
      version: 1,
      type: 'scatter',
      title: { text: 'Sales' },
      x: { column: 'week_of_quarter' },
      y: { column: 'revenue' },
    });
    expect(validateConfig(latest.config).ok).toBe(true);
    choose('Bar and line');
    expect(latest.config).toEqual({ ...base, title: { text: 'Sales' } });
    choose('Matrix');
    expect(latest.config).toEqual({
      version: 1,
      type: 'matrix',
      title: { text: 'Sales' },
      rows: { column: 'week' },
      columns: { column: 'quarter' },
      value: { column: 'revenue' },
    });
    choose('Table');
    expect(latest.config).toEqual({ version: 1, type: 'table', title: { text: 'Sales' } });
  });

  test("lists a table's columns, to show, hide, and move", () => {
    const table: ChartConfig = { version: 1, type: 'table' };
    const { latest } = show(table);
    const names = sampleData.columns.map((column) => column.name);
    fireEvent.click(screen.getByRole('switch', { name: 'Show quarter' }));
    expect(latest.config).toEqual({
      ...table,
      columns: names.filter((name) => name !== 'quarter').map((column) => ({ column })),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move revenue up' }));
    const moved = (latest.config as { columns: { column: string }[] }).columns.map((item) => item.column);
    expect(moved.slice(0, 3)).toEqual(['week', 'revenue', 'week_of_quarter']);
    fireEvent.click(screen.getByRole('button', { name: 'Move revenue down' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Show quarter' }));
    // Every column again, but quarter is now last, so the list stays.
    expect((latest.config as { columns: { column: string }[] }).columns.at(-1)).toEqual({ column: 'quarter' });
  });

  test('goes back to every column when the list says no more than that', () => {
    const { latest } = show({
      version: 1,
      type: 'table',
      columns: sampleData.columns.map((column) => ({ column: column.name })),
    } as ChartConfig);
    fireEvent.click(screen.getByRole('button', { name: 'Move week down' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move week up' }));
    expect(latest.config).toEqual({ version: 1, type: 'table' });
  });

  test('shades a column, and keeps it shaded when its settings are cleared', () => {
    const { latest, container } = show({ version: 1, type: 'table', columns: [{ column: 'revenue' }] });
    const shade = () => (latest.config as TableChartConfig).columns?.[0]?.shade;
    fireEvent.click(screen.getByRole('button', { name: 'Settings for revenue' }));
    const toggle = () => screen.getByLabelText(/^Shade by value/);
    fireEvent.click(toggle());
    expect(shade()).toEqual({});
    fireEvent.change(field(container, 'columns.*.shade.color'), { target: { value: '#12355b' } });
    expect(shade()).toEqual({ color: '#12355b' });
    fireEvent.change(field(container, 'columns.*.shade.color'), { target: { value: '' } });
    expect(shade()).toEqual({});
    fireEvent.click(toggle());
    expect(latest.config).not.toHaveProperty('columns.0.shade');
  });

  test('switching the scale drops the settings of the other one', () => {
    const table: TableChartConfig = { version: 1, type: 'table', columns: [{ column: 'revenue', shade: { color: 'red' } }] };
    const two = setValue(table, ['columns', 0, 'shade', 'scale'], 'positive-negative');
    expect(two.columns![0]!.shade).toEqual({ scale: 'positive-negative' });
    const lower = setValue(setValue(two, ['columns', 0, 'shade', 'middle'], 5), ['columns', 0, 'shade', 'better'], 'lower');
    expect(validateConfig(lower).ok).toBe(true);
    expect(setValue(lower, ['columns', 0, 'shade', 'scale'], undefined).columns![0]!.shade).toEqual({});

    const matrix: MatrixChartConfig = {
      version: 1,
      type: 'matrix',
      rows: { column: 'quarter' },
      columns: { column: 'week_of_quarter' },
      value: { column: 'revenue' },
      shading: { show: true, color: 'red' },
    };
    const shaded = setValue(matrix, ['shading', 'scale'], 'positive-negative');
    expect(shaded.shading).toEqual({ show: true, scale: 'positive-negative' });
    expect(setValue({ ...matrix, shading: { scale: 'positive-negative', middle: 3 } }, ['shading', 'scale'], undefined)).not.toHaveProperty(
      'shading',
    );
  });

  test('adds, moves, and removes color rules', () => {
    const { latest } = show({ version: 1, type: 'table' } as ChartConfig);
    fireEvent.click(screen.getByRole('button', { name: 'Add a color rule', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a color rule', hidden: true }));
    const rules = () => (latest.config as { colorRules?: unknown[] }).colorRules;
    expect(rules()).toHaveLength(2);
    expect(validateConfig(latest.config).ok).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Move rule 1 down', hidden: true }));
    expect(validateConfig(latest.config).ok).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove rule 2', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove rule 1', hidden: true }));
    expect(rules()).toBeUndefined();
  });

  test('turns on the lines of a distribution, which has none at first', async () => {
    const { latest, container } = show<DistributionChartConfig>({
      version: 1,
      type: 'distribution',
      values: { column: 'revenue' },
    });
    fireEvent.click(within(container).getByRole('button', { name: 'Lines' }));
    expect(field(container, 'markers.median').checked).toBe(false);
    expect(field(container, 'markers.average').checked).toBe(false);
    fireEvent.click(field(container, 'markers.median'));
    expect(latest.config.markers).toEqual({ median: true });
    const percentiles = field(container, 'markers.percentiles.*');
    // The section takes a moment to open.
    await waitFor(() => {
      percentiles.focus();
      expect(document.activeElement).toBe(percentiles);
    });
    for (const typed of ['90th', '25%', 'most', '100', '25']) {
      fireEvent.change(percentiles, { target: { value: typed } });
      fireEvent.keyDown(percentiles, { key: 'Enter' });
    }
    expect(latest.config.markers).toEqual({ median: true, percentiles: [25, 90] });
    fireEvent.click(field(container, 'markers.median'));
    expect(latest.config.markers).toEqual({ percentiles: [25, 90] });
  });

  test('drops the settings of a distribution that no longer apply', () => {
    const distribution: DistributionChartConfig = {
      version: 1,
      type: 'distribution',
      values: { column: 'revenue' },
      bins: { by: 'width', width: 500, from: 0 },
      markers: { median: true },
    };
    // A width doesn't go with a number of bins.
    expect(setValue(distribution, ['bins', 'by'], 'count').bins).toEqual({ by: 'count', from: 0 });
    expect(setValue(distribution, ['bins', 'by'], undefined).bins).toEqual({ from: 0 });

    const choose = (name: string) => {
      const { latest, container } = show(distribution);
      const input = field(container, 'values.column');
      fireEvent.click(input);
      const options = document.getElementById(input.getAttribute('aria-controls')!)!;
      fireEvent.click(within(options).getByRole('option', { name, hidden: true }));
      return latest.config;
    };
    // Bins belong to the old column's values, and lines need numbers.
    expect(choose('new_customers')).toEqual({ ...distribution, values: { column: 'new_customers' }, bins: undefined });
    expect(choose('quarter')).toEqual({ version: 1, type: 'distribution', values: { column: 'quarter' } });
  });

  test('switches to a distribution and back with the same values', () => {
    const chart = changeType(base, 'distribution', sampleData);
    expect(chart).toEqual({ version: 1, type: 'distribution', values: { column: 'revenue' } });
    expect(changeType(chart, 'series', sampleData)).toMatchObject({ series: [{ column: 'revenue' }] });
    const scatter: ChartConfig = { version: 1, type: 'scatter', x: { column: 'new_customers' }, y: { column: 'revenue' } };
    expect(changeType(scatter, 'distribution', sampleData)).toMatchObject({ values: { column: 'new_customers' } });

    // Bars of how many have each number are a distribution already.
    const counts = { columns: [{ name: 'items', type: 'int4' }, { name: 'count', type: 'int8' }], rows: [['1', '5']] };
    const bars: ChartConfig = { version: 1, type: 'series', x: { column: 'items' }, series: [{ type: 'bar', column: 'count' }] };
    const counted = changeType(bars, 'distribution', counts);
    expect(counted).toMatchObject({ values: { column: 'items' }, counts: { column: 'count' } });
    expect(changeType(counted, 'series', counts)).toEqual(bars);
  });

  const abTest: AbTestChartConfig = {
    version: 1,
    type: 'ab-test',
    groups: { column: 'variant' },
    steps: [{ column: 'visited' }, { column: 'added_to_cart' }, { column: 'started_checkout' }, { column: 'paid' }],
  };

  test('makes an A/B test of a query with nothing else to set', () => {
    const bars: ChartConfig = { version: 1, type: 'series', x: { column: 'variant' }, series: [{ type: 'bar', column: 'visited' }] };
    const chart = changeType(bars, 'ab-test', checkoutTest);
    expect(chart).toEqual(abTest);
    expect(resolveChart(chart, checkoutTest).ok).toBe(true);
    expect(changeType(chart, 'series', checkoutTest)).toMatchObject({ x: { column: 'variant' }, series: [{ column: 'paid' }] });
    // Without two steps, it says what's missing.
    const counts = { columns: [{ name: 'variant', type: 'text' }, { name: 'n', type: 'int8' }], rows: [['A', '1']] };
    const problems = validateConfig(changeType(bars, 'ab-test', counts));
    expect(problems.ok || problems.problems[0]!.message).toMatch(/needs two steps/);
  });

  test('drops the settings of an A/B test that no longer mean anything', () => {
    const full: AbTestChartConfig = {
      ...abTest,
      groups: { column: 'variant', control: 'Control', names: { Control: 'Old' } },
      goal: 'paid',
      test: { show: 'higher-by', margin: 1, detect: 2, confidence: 99 },
    };
    const set = (path: (string | number)[], value: unknown) => tidyAbTest(full, setValue(full, path, value)) as AbTestChartConfig;
    expect(set(['groups', 'column'], 'other').groups).toEqual({ column: 'other' });
    expect(set(['test', 'show'], 'not-lower').test).toEqual({ show: 'not-lower', margin: 1, confidence: 99 });
    expect(set(['test', 'show'], undefined).test).toEqual({ detect: 2, confidence: 99 });
    expect(tidyAbTest(full, removeItem(full, 'steps', 3))).not.toHaveProperty('goal');
    expect(tidyAbTest(full, removeItem(full, 'steps', 1))).toHaveProperty('goal', 'paid');
  });

  test('adds and removes steps, but keeps two', () => {
    const two = { ...abTest, steps: abTest.steps.slice(0, 2) };
    expect(addStep(two, checkoutTest).steps).toEqual(abTest.steps.slice(0, 3));
    const { latest } = show(two, checkoutTest);
    expect(screen.queryByRole('button', { name: 'Remove visited' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a step' }));
    expect(latest.config.steps).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Remove visited' }));
    expect(latest.config.steps.map(({ column }) => column)).toEqual(['added_to_cart', 'started_checkout']);
  });

  test('sets how sure an A/B test has to be', () => {
    const { latest, container } = show(abTest, checkoutTest);
    const choose = (path: string, option: string) => {
      const input = field(container, path);
      fireEvent.click(input);
      const options = document.getElementById(input.getAttribute('aria-controls')!)!;
      fireEvent.click(within(options).getByRole('option', { name: option, hidden: true }));
    };
    expect(field(container, 'groups.control').placeholder).toBe('Control');
    choose('test.confidence', '99%');
    expect(latest.config.test).toEqual({ confidence: 99 });
    choose('test.confidence', 'Another level');
    const level = screen.getByLabelText<HTMLInputElement>('Level, in percent');
    fireEvent.change(level, { target: { value: '97.5' } });
    expect(latest.config.test).toEqual({ confidence: 97.5 });
    choose('test.confidence', '95%');
    expect(latest.config).not.toHaveProperty('test');
    choose('test.power', '90%');
    expect(latest.config.test).toEqual({ power: 90 });
    choose('test.power', '80%');
    choose('test.show', 'Not lower, within a margin');
    expect(screen.getByText('This kind of test needs a margin, in points.')).toBeTruthy();
    expect(field(container, 'test.detect')).toBeNull();
    fireEvent.change(field(container, 'test.margin'), { target: { value: '1' } });
    expect(latest.config.test).toEqual({ show: 'not-lower', margin: 1 });
    choose('test.show', 'Different from control (two-sided)');
    expect(latest.config).toEqual(abTest);
  });

  test('shows a problem at its field, and recovers', () => {
    const { container } = show({ ...base, referenceLines: [{ value: 5 }] });
    const value = field(container, 'referenceLines.*.value');
    fireEvent.change(value, { target: { value: '' } });
    expect(screen.getByText('"value" is required.')).toBeTruthy();
    fireEvent.change(value, { target: { value: '7' } });
    expect(screen.queryByText('"value" is required.')).toBeNull();
  });
});
