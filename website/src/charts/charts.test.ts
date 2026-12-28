import { json } from '@codemirror/lang-json';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { describe, expect, test } from 'vitest';

import { sampleData } from './samples/data';
import { examples } from './samples/examples';
import { compileChart, shownTicks, tileLabel } from './compile';
import {
  chartJsonSchema,
  type ChartConfig,
  type ColorRuleConfig,
  type DistributionChartConfig,
  type ScatterChartConfig,
  type SeriesChartConfig,
  type SeriesConfig,
  type TreemapChartConfig,
  type ValueFormat,
} from './config';
import { formatTime, numberFormatter, parseNumber, parseTime, timePatternFor } from './format';
import { completeConfig, locatePath, locateSyntaxError } from './jsonAssist';
import type { JsonSchema } from './jsonSchema';
import {
  resolveChart,
  type ChartData,
  type DrawnChart,
  type ResolvedDistribution,
  type ResolvedFunnelChart,
  type ResolvedPieChart,
  type ResolvedScatterChart,
  type ResolvedSeriesChart,
  type ResolvedMatrix,
  type ResolvedTable,
  type ResolvedTreemap,
  passes,
  sortRows,
} from './resolve';
import { squarify } from './squarify';
import { chartThemes } from './theme';
import { distributionTooltipContent, funnelTooltipContent, scatterTooltipContent, tooltipContent, treemapTooltipContent } from './tooltip';
import { formatPath, parseConfig, validateConfig } from './validate';

const base: SeriesChartConfig = { version: 1, type: 'series', x: { column: 'x' }, series: [{ type: 'line', column: 'y' }] };

function table(types: Record<string, string>, ...rows: (string | null)[][]): ChartData {
  return { columns: Object.entries(types).map(([name, type]) => ({ name, type })), rows };
}

function problemsOf(config: unknown): string[] {
  const checked = validateConfig(config);
  return checked.ok ? [] : checked.problems.map(({ path, message }) => `${formatPath(path)}: ${message}`);
}

function resolveError(config: ChartConfig, data: ChartData): string {
  const resolved = resolveChart(config, data);
  return resolved.ok ? 'no error' : resolved.problems.map(({ path, message }) => `${formatPath(path)}: ${message}`).join('\n');
}

function resolved(config: SeriesChartConfig, data: ChartData): ResolvedSeriesChart;
function resolved(config: ChartConfig, data: ChartData): DrawnChart;
function resolved(config: ChartConfig, data: ChartData) {
  const result = resolveChart(config, data);
  if (!result.ok) {
    throw new Error(result.problems[0]!.message);
  }
  return result.value as DrawnChart;
}

describe('validating', () => {
  test('accepts the smallest config', () => {
    expect(problemsOf(base)).toEqual([]);
  });

  test.each([
    ['a missing field', { ...base, x: {} }, 'x.column: "column" is required.'],
    ['an unknown field', { ...base, titel: 'a' }, 'titel: There is no field named "titel" here.'],
    ['a nested unknown field', { ...base, x: { column: 'x', overrides: {} } }, 'x.overrides: There is no field'],
    ['a wrong choice', { ...base, series: [{ type: 'pie', column: 'y' }] }, 'series[0].type: Use "bar", "line".'],
    ['a wrong version', { ...base, version: 2 }, 'version: Use 1.'],
    ['a bad color', { ...base, colors: ['url(//x)'] }, 'colors[0]: Use a color'],
    ['an unknown axis', { ...base, series: [{ type: 'bar', column: 'y', axis: 'b' }] }, 'series[0].axis: There is no Y axis'],
    ['settings for another type', { ...base, series: [{ type: 'bar', column: 'y', line: {} }] }, 'series[0].line: These settings only apply to a line'],
    ['a mixed stack', { ...base, series: [{ type: 'bar', column: 'y', stack: 's' }, { type: 'line', column: 'y', stack: 's' }] }, 'series[1].stack: Series in one stack'],
  ])('rejects %s', (_name, config, message) => {
    expect(problemsOf(config).join('\n')).toContain(message);
  });

  test('explains broken JSON', () => {
    const checked = parseConfig('{"version": 1,');
    expect(checked.ok ? '' : checked.problems[0]!.message).toContain("isn't valid JSON");
  });
});

describe('formatting', () => {
  test('keeps every digit of large numbers', () => {
    expect(numberFormatter()('9007199254740993')).toBe('9,007,199,254,740,993');
    expect(numberFormatter({ type: 'currency', currency: 'USD' })('12345678901234567.89')).toBe('$12,345,678,901,234,567.89');
  });

  test('applies each format', () => {
    expect(numberFormatter({ type: 'percent', decimals: 1 })('0.0256')).toBe('2.6%');
    expect(numberFormatter({ type: 'number', compact: true, suffix: ' km' })(12_345)).toBe('12.3K km');
    expect(numberFormatter({ type: 'number', decimals: 2 })('5')).toBe('5.00');
  });

  test('reads only real numbers', () => {
    expect(['1.50', '-2', '1e3', '', ' ', 'NaN', '0x10', '1,000'].map(parseNumber)).toEqual([1.5, -2, 1000, null, null, null, null, null]);
  });

  test('keeps the clock time that Postgres showed', () => {
    const pattern = 'YYYY-MM-DD HH:mm';
    expect(formatTime(parseTime('2026-12-20 23:30:00.5+03')!, pattern)).toBe('2026-12-20 23:30');
    expect(formatTime(parseTime('2026-12-20')!, '[Q]Q YYYY')).toBe('Q4 2026');
    expect(parseTime('infinity')).toBeNull();
  });

  test('writes times in no more detail than they have, and never two as one', () => {
    const written = (...times: string[]) => {
      const read = times.map((time) => parseTime(time)!);
      return read.map((time) => formatTime(time, timePatternFor(read)));
    };
    expect(written('2026-01-01', '2026-02-01')).toEqual(['Jan 2026', 'Feb 2026']);
    expect(written('2026-01-01 00:00:00', '2026-01-02 00:00:00')).toEqual(['Jan 1, 2026', 'Jan 2, 2026']);
    expect(written('2026-01-01 09:00:00', '2026-01-01 10:00:00')).toEqual(['Jan 1, 2026 09:00', 'Jan 1, 2026 10:00']);
    expect(written('2026-01-01 09:00:00', '2026-01-01 09:00:01')).toEqual(['Jan 1, 2026 09:00:00', 'Jan 1, 2026 09:00:01']);
  });
});

describe('resolving', () => {
  const long = table(
    { month: 'date', region: 'text', revenue: 'numeric' },
    ['2026-01-01', 'North', '10'],
    ['2026-01-01', 'South', '20'],
    ['2026-02-01', 'North', '30'],
    ['2026-02-01', 'South', null],
  );
  const wide = table(
    { month: 'date', North: 'numeric', South: 'numeric' },
    ['2026-01-01', '10', '20'],
    ['2026-02-01', '30', null],
  );

  test('makes the same chart from one column per measure and from splitBy', () => {
    const split = resolved({ version: 1, type: 'series', x: { column: 'month' }, series: [{ type: 'bar', column: 'revenue', splitBy: { column: 'region' } }] }, long);
    const columns = resolved({ version: 1, type: 'series', x: { column: 'month' }, series: [{ type: 'bar', column: 'North' }, { type: 'bar', column: 'South' }] }, wide);
    const shape = (chart: typeof split) => chart.series.map(({ name, points }) => ({ name, points }));
    expect(shape(split)).toEqual(shape(columns));
    expect(split.x).toEqual({
      type: 'category',
      labels: ['Jan 2026', 'Feb 2026'],
      texts: ['2026-01-01', '2026-02-01'],
    });
  });

  test('uses a time axis for lines, in order of time', () => {
    const chart = resolved(base, table({ x: 'timestamptz', y: 'int8' }, ['2026-02-01 00:00:00+03', '2'], ['2026-01-01 00:00:00+03', '1']));
    expect(chart.x.type).toBe('time');
    expect(chart.series[0]!.points.map((point) => point.y)).toEqual([1, 2]);
  });

  test('reads MongoDB’s dates as times and its numbers as numbers, keeping every digit', () => {
    const chart = resolved(base, table({ x: 'date', y: 'decimal' }, ['2026-02-01T00:00:00Z', '2.5'], ['2026-01-01T00:00:00.123Z', '1.25']));
    expect(chart.x.type).toBe('time');
    expect(chart.series[0]!.points.map((point) => point.y)).toEqual([1.25, 2.5]);
    for (const type of ['int', 'long', 'double']) {
      expect(resolved(base, table({ x: 'string', y: type }, ['a', '9007199254740993'])).series[0]!.points[0]!.text).toBe('9007199254740993');
    }
  });

  test("keeps the query's order for categories unless asked", () => {
    const data = table({ x: 'int4', y: 'int8' }, ['10', '1'], ['9', '2'], [null, '3']);
    const labels = (sort?: 'ascending' | 'descending') => {
      const { x } = resolved({ ...base, x: { column: 'x', sort } }, data);
      return x.type === 'category' && x.labels;
    };
    expect(labels()).toEqual(['10', '9', 'null']);
    expect(labels('ascending')).toEqual(['9', '10', 'null']);
  });

  test('makes series names unique', () => {
    const chart = resolved({ ...base, series: [{ type: 'bar', column: 'y' }, { type: 'line', column: 'y' }] }, table({ x: 'text', y: 'int8' }, ['a', '1']));
    expect(chart.series.map((item) => item.name)).toEqual(['y', 'y (2)']);
  });

  test.each([
    ['a missing column', base, table({ a: 'text', y: 'int8' }, ['a', '1']), 'x.column: The result has no column named "x". It has: a, y.'],
    ['a duplicate column', base, { columns: [{ name: 'x', type: 'text' }, { name: 'y', type: 'int8' }, { name: 'y', type: 'int8' }], rows: [['a', '1', '2']] }, 'with AS'],
    ['text as Y', base, table({ x: 'text', y: 'text' }, ['a', 'lots']), 'series[0].column: "y" contains "lots"'],
    ['two rows for a category', base, table({ x: 'text', y: 'int8' }, ['a', '1'], ['a', '2']), '"y" has 2 rows for "a"'],
    ['no rows', base, table({ x: 'text', y: 'int8' }), 'no rows'],
    ['zero on a log scale', { ...base, y: [{ id: 'l', scale: 'log' as const }] }, table({ x: 'text', y: 'int8' }, ['a', '0']), 'log scale'],
    ['text on a time axis', { ...base, x: { column: 'x', type: 'time' as const } }, table({ x: 'text', y: 'int8' }, ['a', '0']), "isn't a date"],
  ])('explains %s', (_name, config, data, message) => {
    expect(resolveError(config, data)).toContain(message);
  });

  test('refuses more series than anyone could read', () => {
    const rows = Array.from({ length: 51 }, (_, i) => ['a', String(i), '1']);
    const config: SeriesChartConfig = { ...base, series: [{ type: 'line', column: 'y', splitBy: { column: 'g' } }] };
    expect(resolveError(config, table({ x: 'text', g: 'text', y: 'int8' }, ...rows))).toContain('more than 50 series');
  });

  test('warns about anything that is drawn but could mislead', () => {
    const data = table({ x: 'date', y: 'int8' }, ['2026-01-01', '1'], ['2026-01-01', '2'], [null, '3']);
    const { warnings } = resolved(base, { ...data, truncated: true });
    expect(warnings.join('\n')).toMatch(/cut off[^]*1 row without a value[^]*several values at the same place/);
  });
});

describe('compiling', () => {
  type Compiled = { series: { data: unknown[]; connectNulls?: boolean }[] };
  const compile = (config: ChartConfig, data: ChartData = sampleData) => compileChart(resolved(config, data), chartThemes.light) as unknown as Compiled;

  test('every type of chart has an example, each at its own address', () => {
    const { oneOf } = chartJsonSchema() as unknown as { oneOf: { properties: { type: { const: string } } }[] };
    const types = oneOf.map(({ properties }) => properties.type.const);
    expect([...new Set(examples.map(({ config }) => config.type))].sort()).toEqual(types.sort());
    expect(new Set(examples.map(({ id }) => id)).size).toBe(examples.length);
    expect(examples.every(({ id }) => /^[a-z-]+$/.test(id))).toBe(true);
  });

  test.each(examples.map((example) => [example.name, example] as const))(
    'the "%s" example works',
    (_name, { config, data }) => {
      expect(problemsOf(config)).toEqual([]);
      const chart = resolveChart(config, data);
      expect(chart.ok && chart.value.warnings).toEqual([]);
      if (chart.ok && chart.value.type === 'matrix') {
        expect(chart.value.cells.length).toBeGreaterThan(0);
      } else if (chart.ok && chart.value.type === 'table') {
        expect(chart.value.rows.length).toBe(data.rows.length);
      } else if (chart.ok && chart.value.type === 'ab-test') {
        expect(chart.value.groups.length).toBe(data.rows.length);
      } else if (chart.ok && chart.value.type === 'number') {
        expect(chart.value.text).not.toBeNull();
      } else {
        expect(compile(config, data).series.length).toBeGreaterThan(0);
      }
    },
  );

  test.each(examples.map((example) => [example.name, example] as const))(
    'the "%s" example comes out the same from BigQuery',
    (_name, { config, data = sampleData }) => {
      const types: Record<string, string> = { text: 'string', date: 'date', int4: 'int64', int8: 'int64', numeric: 'numeric' };
      const columns = data.columns.map(({ name, type }) => {
        expect(types).toHaveProperty(type);
        return { name, type: types[type]! };
      });
      // BigQuery leaves out zeros at the end of a numeric: 18250, not 18250.00.
      const rows = data.rows.map((row) =>
        row.map((value, i) => (columns[i]!.type === 'numeric' && value?.includes('.') ? value.replace(/\.?0+$/, '') : value)),
      );
      const chart = resolveChart(config, { ...data, columns, rows });
      expect(chart.ok).toBe(true);
      // As JSON, since charts hold functions, which are never equal.
      expect(JSON.stringify(chart)).toBe(JSON.stringify(resolveChart(config, { ...data, rows })));
    },
  );

  test('draws missing values as gaps unless asked', () => {
    const data = table({ x: 'text', y: 'int8' }, ['a', '1'], ['b', null], ['c', '3']);
    const line = (missing?: 'gap' | 'connect' | 'zero') => compile({ ...base, series: [{ type: 'line', column: 'y', missing }] }, data).series[0]!;
    expect(line()).toMatchObject({ data: [1, null, 3], connectNulls: false });
    expect(line('connect')).toMatchObject({ data: [1, null, 3], connectNulls: true });
    expect(line('zero')).toMatchObject({ data: [1, 0, 3] });
  });

  test('includes zero on every Y axis, unless the config sets a minimum', () => {
    const axes = (y: SeriesChartConfig['y']) =>
      (
        compile({
          ...base,
          y,
          series: [
            { type: 'bar', column: 'y', axis: 'left' },
            { type: 'line', column: 'y', axis: 'right' },
          ],
        }, table({ x: 'text', y: 'int8' }, ['a', '92'], ['b', '95'])) as unknown as { yAxis: { scale: boolean; min?: number }[] }
      ).yAxis;
    // ECharts leaves zero out only when `scale` is on.
    expect(axes([{ id: 'left' }, { id: 'right' }]).map(({ scale, min }) => [scale, min])).toEqual([[false, undefined], [false, undefined]]);
    expect(axes([{ id: 'left' }, { id: 'right', min: 90 }])[1]).toMatchObject({ min: 90 });
  });
});

describe('pie charts', () => {
  const compile = (config: ChartConfig, data: ChartData) => compileChart(resolved(config, data), chartThemes.light);
  const pie: ChartConfig = { version: 1, type: 'pie', slices: { column: 'name' }, value: { column: 'n' } };
  const data = (...rows: (string | null)[][]) => table({ name: 'text', n: 'int8' }, ...rows);

  test('keeps the order unless asked, and works out shares', () => {
    const chart = resolved({ ...pie, sort: 'descending' }, data(['a', '1'], ['b', '3'])) as ResolvedPieChart;
    expect(chart.slices.map((slice) => slice.name)).toEqual(['b', 'a']);
    expect(chart.total).toBe(4);
    const labels = compile(pie, data(['a', '1'], ['b', '3'])) as unknown as {
      series: { label: { formatter: (p: { dataIndex: number }) => string } }[];
    };
    expect(labels.series[0]!.label.formatter({ dataIndex: 1 })).toBe(
      `b: ${(0.75).toLocaleString(undefined, { style: 'percent', minimumFractionDigits: 1 })}`,
    );
  });

  test.each([
    ['repeated slices', data(['a', '1'], ['a', '2']), 'slices.column: "name" has several rows for "a"'],
    ['negative values', data(['a', '-1']), "can't show negative values"],
    ['nothing but zero', data(['a', '0'], ['b', null]), 'zero or missing'],
    ['too many slices', data(...Array.from({ length: 51 }, (_, i) => [String(i), '1'])), 'too many to read'],
  ])('explains %s', (_name, rows, message) => {
    expect(resolveError(pie, rows)).toContain(message);
  });

  test('warns about rows it leaves out', () => {
    expect((resolved(pie, data(['a', '1'], ['b', null])) as ResolvedPieChart).warnings).toEqual(['1 row without a value in "n" isn\'t shown.']);
  });

  test('needs a type', () => {
    expect(problemsOf({ version: 1, x: { column: 'x' }, series: [] })).toEqual([
      'type: "type" must be one of: "series", "pie", "treemap", "scatter", "funnel", "distribution", "ab-test", "number", "table", "matrix".',
    ]);
    expect(problemsOf({ ...pie, value: { column: 'n', format: { type: 'date' } } })).toEqual([
      'value.format.type: "type" must be one of: "number", "currency", "percent".',
    ]);
  });
});

describe('matrices', () => {
  const matrix: ChartConfig = {
    version: 1,
    type: 'matrix',
    rows: { column: 'r' },
    columns: { column: 'c' },
    value: { column: 'v' },
  };
  const data = (...rows: (string | null)[][]) => table({ r: 'text', c: 'text', v: 'numeric' }, ...rows);
  const crossed = (config: Partial<ChartConfig>, rows: ChartData) => {
    const result = resolveChart({ ...matrix, ...config } as ChartConfig, rows);
    if (!result.ok) {
      throw new Error(result.problems[0]!.message);
    }
    return result.value as ResolvedMatrix;
  };
  const grid = (chart: ResolvedMatrix) => chart.cells.map((row) => row.map((cell) => cell.text));

  test("crosses two columns in the query's order, with blank cells where nothing meets", () => {
    const chart = crossed({}, data(['b', 'x', '1.50'], ['a', 'y', '2'], ['b', 'y', '3']));
    expect(chart.rows).toEqual(['b', 'a']);
    expect(chart.columns).toEqual(['x', 'y']);
    // Without a summary, each cell is its own row's value, never combined.
    expect(grid(chart)).toEqual([
      ['1.5', '3'],
      [null, '2'],
    ]);
    expect(chart.valueHeading).toBe('v');
    expect(chart.totals).toBeNull();
  });

  test('refuses two rows in one cell without a summary', () => {
    expect(resolveError(matrix, data(['a', 'x', '1'], ['a', 'x', '2']))).toBe(
      'summary: Several rows fall where "r" is "a" and "c" is "x". Add them up in the SQL with GROUP BY, or choose a summary to combine them.',
    );
  });

  test.each([
    ['sum', ['4', '5'], '9', 'Sum of v'],
    ['average', ['4', '5'], '4.5', 'Average of v'],
    ['count', ['4', null], '1', 'Count of v'],
    ['min', ['4', '5'], '4', 'Minimum of v'],
    ['max', ['4', '5'], '5', 'Maximum of v'],
  ] as const)('combines rows with %s, and says so', (summary, values, expected, heading) => {
    const chart = crossed({ summary }, data(...values.map((v) => ['a', 'x', v])));
    expect(grid(chart)).toEqual([[expected]]);
    expect(chart.valueHeading).toBe(heading);
  });

  test('totals combine the rows themselves with the same summary', () => {
    const chart = crossed(
      { summary: 'average', totals: true },
      data(['a', 'x', '1'], ['a', 'x', '2'], ['a', 'y', '9'], ['b', 'x', '6']),
    );
    expect(grid(chart)).toEqual([
      ['1.5', '9'],
      ['6', null],
    ]);
    // Row a's average is of 1, 2, and 9, not of the cells' averages.
    expect(chart.totals!.label).toBe('Average');
    expect(chart.totals!.rows.map((cell) => cell.text)).toEqual(['4', '6']);
    expect(chart.totals!.columns.map((cell) => cell.text)).toEqual(['3', '9']);
    expect(chart.totals!.all.text).toBe('4.5');
  });

  test('cannot show totals or sort by total without a summary', () => {
    expect(problemsOf({ ...matrix, totals: true })).toEqual([
      'totals: Totals need a summary that says how to combine the rows, such as sum.',
    ]);
    expect(problemsOf({ ...matrix, rows: { column: 'r', sort: 'total' } })).toHaveLength(1);
    expect(problemsOf({ ...matrix, shading: { middle: 1 } })[0]).toMatch(/^shading.middle/);
  });

  test('sorts by name or by largest total', () => {
    const rows = data(['b', 'x', '1'], ['c', 'x', '9'], ['a', 'x', '5'], [null, 'x', '2']);
    expect(crossed({ rows: { column: 'r', sort: 'name' } }, rows).rows).toEqual(['a', 'b', 'c', null]);
    expect(crossed({ summary: 'sum', rows: { column: 'r', sort: 'total' } }, rows).rows).toEqual(['c', 'a', null, 'b']);
  });

  test('keeps null apart from the text "null"', () => {
    const chart = crossed({}, data([null, 'x', '1'], ['null', 'x', '2']));
    expect(chart.rows).toEqual([null, 'null']);
  });

  test('shades from the smallest value to the largest, unless turned off', () => {
    const rows = data(['a', 'x', '10'], ['a', 'y', '20'], ['b', 'x', '30'], ['b', 'y', null]);
    expect(crossed({}, rows).cells.map((row) => row.map((cell) => cell.shade))).toEqual([
      [0, 0.5],
      [1, null],
    ]);
    expect(crossed({ shading: { show: false } }, rows).cells[1]![0]!.shade).toBeNull();
    const two = crossed({ shading: { scale: 'positive-negative', middle: 20 } }, rows);
    expect(two.shadeKey).toEqual({ middle: '20', above: 'positive', below: 'negative' });
    expect(two.cells.flat().map((cell) => cell.shadeColor)).toContain('negative');
    expect(crossed({ shading: { show: false, scale: 'positive-negative', middle: 20 } }, rows).shadeKey).toBeNull();
  });

  test.each([
    ['text values', data(['a', 'x', 'lots']), 'contains "lots", which isn\'t a number'],
    [
      'too many rows',
      data(...Array.from({ length: 201 }, (_, i) => [String(i), 'x', '1'])),
      'too many rows to read (at most 200)',
    ],
    [
      'too many columns',
      data(...Array.from({ length: 51 }, (_, i) => ['a', String(i), '1'])),
      'swap the rows and columns',
    ],
  ])('explains %s', (_name, rows, message) => {
    expect(resolveError(matrix, rows)).toContain(message);
  });
});

describe('tables', () => {
  const plain: ChartConfig = { version: 1, type: 'table' };
  const data = table(
    { name: 'text', n: 'int8', day: 'date' },
    ['b', '10', '2026-01-02'],
    ['a', '2', null],
    ['c', null, '2026-01-01'],
  );
  const tabled = (config: ChartConfig, rows = data) => {
    const result = resolveChart(config, rows);
    if (!result.ok) {
      throw new Error(result.problems[0]!.message);
    }
    return result.value as ResolvedTable;
  };
  const texts = (chart: ResolvedTable) => chart.rows.map((row) => row.map((cell) => cell.text));

  test('shows every column as it comes, numbers on the right', () => {
    const chart = tabled(plain);
    expect(chart.columns.map((column) => [column.heading, column.align])).toEqual([
      ['name', 'left'],
      ['n', 'right'],
      ['day', 'left'],
    ]);
    expect(texts(chart)).toEqual([
      ['b', '10', '2026-01-02'],
      ['a', '2', null],
      ['c', null, '2026-01-01'],
    ]);
  });

  test('shows only the columns listed, in their order, with headings and formats', () => {
    const chart = tabled({
      ...plain,
      columns: [
        { column: 'day', heading: 'Day', format: { type: 'date', pattern: 'MMM D' } },
        { column: 'n', format: { type: 'currency', currency: 'USD', decimals: 0 }, align: 'center', width: 80 },
      ],
    });
    expect(chart.columns.map((column) => [column.heading, column.align, column.width])).toEqual([
      ['Day', 'left', null],
      ['n', 'center', 80],
    ]);
    expect(texts(chart)).toEqual([
      ['Jan 2', '$10'],
      [null, '$2'],
      ['Jan 1', null],
    ]);
  });

  test.each([
    ['a missing column', { columns: [{ column: 'nope' }] }, 'no column named "nope". It has: name, n, day'],
    [
      'a number test on text',
      { colorRules: [{ column: 'name', test: 'greater-than', number: 1, background: 'red' }] },
      'Rule 1 compares numbers, but "name" isn\'t a number column',
    ],
    ['shading text', { columns: [{ column: 'name', shade: {} }] }, "can't be shaded"],
    ['a number format on text', { columns: [{ column: 'name', format: { type: 'number' } }] }, "can't have a format"],
    ['sorting by a hidden column', { columns: [{ column: 'n' }], sort: { column: 'name' } }, 'doesn\'t show "name"'],
  ])('explains %s', (_name, settings, message) => {
    expect(resolveError({ ...plain, ...settings } as ChartConfig, data)).toContain(message);
  });

  test('checks that each rule has what its test needs', () => {
    expect(
      problemsOf({ ...plain, colorRules: [{ column: 'n', test: 'between', number: 5, background: 'red' }] }),
    ).toEqual(['colorRules[0].to: "between" needs a "to" for the top of the range.']);
    expect(problemsOf({ ...plain, colorRules: [{ column: 'n', test: 'is-empty' }] })).toEqual([
      'colorRules[0].background: Choose a background, a text color, or both.',
    ]);
    expect(problemsOf({ ...plain, colorRules: [{ column: 'n', test: 'is', background: 'red' }] })).toHaveLength(1);
    expect(problemsOf({ ...plain, rowsPerPage: 30 })).toHaveLength(1);
  });

  test('colors each cell by the first rule that passes for it', () => {
    const chart = tabled({
      ...plain,
      colorRules: [
        { column: 'n', test: 'greater-than', number: 9, background: 'red' },
        { column: 'n', test: 'at-least', number: 0, background: 'blue', textColor: 'white' },
        { column: 'name', test: 'is', value: 'c', background: 'green', scope: 'row' },
      ],
    });
    const colors = chart.rows.map((row) => row.map((cell) => cell.background));
    // "greater than 9" compares numbers, so it's true of 10. The first rule wins in that cell.
    expect(colors).toEqual([
      [null, 'red', null],
      [null, 'blue', null],
      ['green', 'green', 'green'],
    ]);
    expect(chart.rows[1]![1]!.color).toBe('white');
    expect(chart.rows[0]![1]!.color).toBeNull();
  });

  test.each([
    ['contains', { value: 'B' }, 'bc', true],
    ['is', { value: 'B' }, 'b', false],
    ['is-not', { value: 'x' }, null, true],
    ['is-empty', {}, '', true],
    ['is-not-empty', {}, null, false],
    ['equals', { number: 10 }, '10.0', true],
    ['not-equals', { number: 10 }, '9', true],
    ['less-than', { number: 10 }, '10', false],
    ['at-most', { number: 10 }, '10', true],
    ['between', { number: 1, to: 3 }, '3', true],
    ['greater-than', { number: 1 }, null, false],
  ])('tests "%s"', (test, settings, value, expected) => {
    expect(passes({ column: 'x', test, background: 'red', ...settings } as ColorRuleConfig, value)).toBe(expected);
  });

  test('shades around a middle, evenly on both sides', () => {
    const rows = table({ n: 'int8' }, ['-5'], ['5'], ['0'], ['100'], [null]);
    const shades = (settings: object) => {
      const chart = tabled(
        { ...plain, columns: [{ column: 'n', shade: { scale: 'positive-negative', ...settings } }] },
        rows,
      );
      return { cells: chart.rows.map((row) => [row[0]!.shade, row[0]!.shadeColor]), keys: chart.shadeKeys };
    };
    expect(shades({})).toEqual({
      cells: [[0.05, 'negative'], [0.05, 'positive'], [null, undefined], [1, 'positive'], [null, undefined]],
      keys: [],
    });
    // Lower is better swaps the colors, and a middle other than 0 is explained.
    expect(shades({ better: 'lower', middle: 5 })).toEqual({
      cells: [[10 / 95, 'positive'], [null, undefined], [5 / 95, 'positive'], [1, 'negative'], [null, undefined]],
      keys: [{ column: 'n', middle: '5', above: 'negative', below: 'positive' }],
    });
  });

  test('refuses settings of the other scale', () => {
    const shaded = (shade: object) => problemsOf({ ...plain, columns: [{ column: 'n', shade }] });
    expect(shaded({ scale: 'positive-negative', color: 'red' })[0]).toMatch(/^columns\[0\].shade.color: .*its own colors/);
    expect(shaded({ middle: 1 })[0]).toMatch(/^columns\[0\].shade.middle: .*only works with/);
    expect(shaded({ scale: 'one-color', better: 'lower' })).toHaveLength(1);
  });

  test('shades numbers from the smallest to the largest, leaving empty and ruled cells alone', () => {
    const chart = tabled({
      ...plain,
      columns: [{ column: 'n', shade: {} }],
      colorRules: [{ column: 'n', test: 'equals', number: 2, background: 'red' }],
    });
    expect(chart.rows.map((row) => row[0]!.shade)).toEqual([1, null, null]);
    const unruled = tabled(
      { ...plain, columns: [{ column: 'n', shade: {} }] },
      table({ n: 'int8' }, ['10'], ['2'], ['6']),
    );
    expect(unruled.rows.map((row) => row[0]!.shade)).toEqual([1, 0, 0.5]);
  });

  test('sorts the view by numbers, dates, or text, with empty cells last', () => {
    const chart = tabled({ ...plain, sort: { column: 'n', direction: 'descending' } });
    expect(chart.sort).toEqual({ column: 1, direction: 'descending' });
    const names = (column: number, direction: 'ascending' | 'descending') =>
      sortRows(chart.rows, column, direction).map((row) => row[0]!.text);
    expect(names(1, 'ascending')).toEqual(['a', 'b', 'c']);
    expect(names(1, 'descending')).toEqual(['b', 'a', 'c']);
    expect(names(2, 'ascending')).toEqual(['c', 'b', 'a']);
    expect(names(0, 'descending')).toEqual(['c', 'b', 'a']);
    // The chart keeps the query's order.
    expect(chart.rows.map((row) => row[0]!.text)).toEqual(['b', 'a', 'c']);
  });
});

describe('treemaps', () => {
  const treemap: TreemapChartConfig = { version: 1, type: 'treemap', tiles: { column: 'name' }, value: { column: 'n' } };
  const grouped: TreemapChartConfig = { ...treemap, groupBy: { column: 'g' } };
  const data = (...rows: (string | null)[][]) => table({ name: 'text', n: 'numeric', g: 'text' }, ...rows);
  const plot = (config: ChartConfig, rows: ChartData) => resolved(config, rows) as ResolvedTreemap;
  type Text = { type: string; style: { text?: string; fill: string } };
  const compile = (chart: ResolvedTreemap) =>
    compileChart(chart, chartThemes.light) as unknown as {
      legend: { show: boolean; data: string[]; selectedMode: boolean };
      series: { name: string; data: number[]; renderItem: (p: unknown, api: unknown) => { children: Text[] } }[];
    };
  /** What's drawn for a tile, in a chart of 600 by 400. */
  const draw = (chart: ResolvedTreemap, group = 0, tile = 0) =>
    compile(chart).series[group]!.renderItem({ dataIndex: tile }, { getWidth: () => 600, getHeight: () => 400 }).children;

  test('puts the largest groups and tiles first', () => {
    const rows = data(['a', '1', 'x'], ['b', '5', 'y'], ['c', '3', 'x'], ['a', '4', 'y']);
    const chart = plot(grouped, rows);
    expect(chart.groups.map((group) => [group.name, group.total, group.tiles.map((tile) => tile.name)])).toEqual([
      ['y', 9, ['b', 'a']],
      ['x', 4, ['c', 'a']],
    ]);
    expect(chart.total).toBe(13);
    expect(chart.warnings).toEqual([]);
  });

  test('colors by group, and names the groups in a legend that hides nothing', () => {
    const chart = plot(
      { ...grouped, groupBy: { column: 'g', names: { x: 'Ex' }, colors: { x: '#ffff00' } } },
      data(['a', '9', 'y'], ['b', '1', 'x']),
    );
    const { legend, series } = compile(chart);
    expect(legend).toMatchObject({ show: true, data: ['y', 'Ex'], selectedMode: false });
    expect(series.map((item) => item.name)).toEqual(['y', 'Ex']);
    // Labels are black or white, whichever is easier to read.
    expect(draw(chart, 0).map((part) => part.style.fill)).toEqual([chartThemes.light.palette[0], '#ffffff', '#ffffff']);
    expect(draw(chart, 1).map((part) => part.style.fill)).toEqual(['#ffff00', '#000000', '#000000']);
  });

  test('has one color and no legend without groups', () => {
    const chart = plot(treemap, data(...Array.from({ length: 12 }, (_, i) => [String(i), '1', null])));
    const { legend, series } = compile(chart);
    expect(legend.show).toBe(false);
    expect(series).toHaveLength(1);
    expect(series[0]!.data).toHaveLength(12);
    expect(draw(chart, 0, 11)[0]!.style.fill).toBe(chartThemes.light.palette[0]);
    expect(chart.warnings).toEqual([]);
  });

  test('labels tiles with their name, value, or share', () => {
    const label = (content?: 'name' | 'name-value' | 'name-percent') => {
      const chart = plot({ ...treemap, ...(content && { labels: { content } }) }, data(['{b}', '3', null], ['c', '1', null]));
      return draw(chart).flatMap((part) => part.style.text ?? []);
    };
    expect(label()).toEqual(['{b}', '3']);
    expect(label('name')).toEqual(['{b}']);
    expect(label('name-percent')).toEqual([
      '{b}',
      (0.75).toLocaleString(undefined, { style: 'percent', minimumFractionDigits: 1 }),
    ]);
  });

  test('never cuts a value short, and leaves labels out of tiny tiles', () => {
    const label = (width: number, height: number) => tileLabel('Trail runner', '18,400', { x: 0, y: 0, width, height });
    expect(label(100, 60)).toEqual(['Trail runner', '18,400']);
    expect(label(50, 60)).toEqual(['Trail runner']);
    expect(label(100, 30)).toEqual(['Trail runner']);
    expect(label(30, 60)).toEqual([]);
    expect(label(100, 15)).toEqual([]);
  });

  test('fills the space with tiles in proportion, without overlaps', () => {
    const values = [500, 300, 300, 120, 40, 9, 1];
    const box = { x: 10, y: 20, width: 640, height: 280 };
    const tiles = squarify(values, box);
    const scale = (box.width * box.height) / 1270;
    tiles.forEach((tile, i) => {
      expect(tile.width * tile.height).toBeCloseTo(values[i]! * scale, 5);
      expect(tile.x).toBeGreaterThanOrEqual(box.x);
      expect(tile.y).toBeGreaterThanOrEqual(box.y);
      expect(tile.x + tile.width).toBeLessThanOrEqual(box.x + box.width + 1e-6);
      expect(tile.y + tile.height).toBeLessThanOrEqual(box.y + box.height + 1e-6);
      for (const other of tiles.slice(i + 1)) {
        const across = Math.min(tile.x + tile.width, other.x + other.width) - Math.max(tile.x, other.x);
        const down = Math.min(tile.y + tile.height, other.y + other.height) - Math.max(tile.y, other.y);
        expect(Math.min(across, down)).toBeLessThan(1e-6);
      }
    });
    expect(tiles[0]).toMatchObject({ x: 10, y: 20 });
    // A box with no room gives tiles with no size, not an endless loop or NaN.
    expect(squarify([2, 1], { x: 0, y: 0, width: 0, height: 5 }).every((tile) => tile.width * tile.height === 0)).toBe(true);
  });

  test('says what it leaves out, and what may be too small to see', () => {
    const chart = plot(treemap, data(['a', '99999', null], ['b', '0', null], ['c', null, null], ['d', '1', null]));
    expect(chart.groups[0]!.tiles.map((tile) => tile.name)).toEqual(['a', 'd']);
    expect(chart.warnings).toEqual([
      '2 rows with zero or nothing in "n" aren\'t shown.',
      `1 tile may be too small to see, with less than ${(0.01).toLocaleString()}% of the total.`,
    ]);
  });

  test('shows missing names and groups as null, apart from the text', () => {
    const chart = plot(grouped, data([null, '2', null], ['null', '1', 'null']));
    expect(chart.groups.map((group) => [group.name, group.tiles[0]!.name])).toEqual([
      ['null', 'null'],
      ['null (2)', 'null'],
    ]);
  });

  test('warns about groups beyond the chart colors', () => {
    const rows = data(...Array.from({ length: 9 }, (_, i) => ['a', '1', String(i)]));
    expect(plot(grouped, rows).warnings[0]).toMatch(/^1 group beyond the first 8 is gray/);
  });

  test.each([
    ['repeated tiles', treemap, data(['a', '1', 'x'], ['a', '2', 'y']), 'GROUP BY'],
    ['repeated tiles in a group', grouped, data(['a', '1', 'x'], ['a', '2', 'x']), 'where "g" is "x"'],
    ['text values', treemap, data(['a', 'lots', null]), "isn't a number"],
    ['negative values', treemap, data(['a', '-1', null]), 'Use a bar chart instead'],
    ['nothing but zero', treemap, data(['a', '0', null], ['b', null, null]), 'zero or missing'],
    ['too many tiles', treemap, data(...Array.from({ length: 201 }, (_, i) => [String(i), '1', null])), '201 tiles'],
    ['too many groups', grouped, data(...Array.from({ length: 51 }, (_, i) => ['a', '1', String(i)])), '51 groups'],
  ])('explains %s', (_name, config, rows, message) => {
    expect(resolveError(config, rows)).toContain(message);
  });

  test('refuses settings that would do nothing', () => {
    expect(problemsOf({ ...grouped, color: 'red' })).toEqual([expect.stringContaining('color: Groups need several')]);
    expect(problemsOf({ ...treemap, colors: ['red'], legend: { show: true } })).toEqual([
      expect.stringContaining('colors: "colors" are for groups'),
      expect.stringContaining('legend: The legend names the groups'),
    ]);
  });

  test('describes a tile in the tooltip, as text', () => {
    const chart = plot(grouped, data(['<i>a</i>', '3', '<b>x</b>'], ['b', '1', 'y']));
    const content = (params: unknown) => treemapTooltipContent(chart, ['#000', '#000'], chartThemes.light, params);
    const tile = content({ seriesIndex: 0, dataIndex: 0 }) as HTMLElement;
    expect(tile.querySelector('i, b')).toBeNull();
    expect(tile.textContent).toContain('<i>a</i>');
    expect(tile.textContent).toContain('<b>x</b>');
  });
});

describe('distributions', () => {
  const config: DistributionChartConfig = { version: 1, type: 'distribution', values: { column: 'total' } };
  const numbers = (...values: (string | number | null)[]) =>
    table({ total: 'numeric' }, ...values.map((value) => [value === null ? null : String(value)]));
  const plot = (chart: DistributionChartConfig, rows: ChartData) => resolved(chart, rows) as ResolvedDistribution;
  const hundred = numbers(...Array.from({ length: 100 }, (_, i) => i + 0.5));
  const names = (chart: ResolvedDistribution) => chart.bars.map((bar) => bar.name);
  const ticks = (chart: ResolvedDistribution) => chart.ticks!.map((tick) => tick.text);

  test('needs only a column, and draws no lines unless asked', () => {
    const chart = plot(config, hundred);
    expect(chart.lines).toEqual([]);
    expect(chart.total).toBe(100);
    expect(chart.warnings).toEqual([]);
    expect(names(chart).slice(0, 2)).toEqual(['0 to under 10', '10 to under 20']);
    expect(ticks(chart)).toEqual(['0', '10', '20', '30', '40', '50', '60', '70', '80', '90', '100']);
    expect(chart.bars.map((bar) => bar.share)).toEqual(Array.from({ length: 10 }, () => 0.1));
    expect(chart.bars[4]!.upTo).toEqual({ share: 0.5, limit: 'under 50' });
  });

  test('is the same from rows and from counts, even with a value on several rows', () => {
    const rows = plot(config, numbers(1, 2, 2, 3, 3, 3, ...Array.from({ length: 20 }, () => 4)));
    const counts = table({ total: 'numeric', n: 'int8' }, ['4', '15'], ['1', '1'], ['3', '3'], ['2', '2'], ['4.0', '5'], ['9', '0']);
    const counted = plot({ ...config, counts: { column: 'n' } }, counts);
    expect(counted.bars).toEqual(rows.bars);
    expect(names(counted)).toEqual(['1', '2', '3', '4']);
    expect(counted.bars[2]!.upTo).toEqual({ share: 6 / 26, limit: '3 or less' });
  });

  test('sets a tail apart, and names it by where it starts', () => {
    const chart = plot(
      { ...config, values: { column: 'total', format: { type: 'currency', currency: 'USD' } } },
      numbers(...Array.from({ length: 200 }, (_, i) => (i + 0.5) / 2), 12_500, -7000),
    );
    const [first, last] = [chart.bars[0]!, chart.bars.at(-1)!];
    expect([first.name, last.name]).toEqual(['Under $0', '$100 or more']);
    expect([first.count, last.count]).toEqual([1, 1]);
    // An empty place on each side.
    expect([chart.bars[1]!.slot, chart.slots - chart.bars.at(-2)!.slot]).toEqual([2, 3]);
    expect([ticks(chart)[0], ticks(chart).at(-1)]).toEqual(['<$0', '$100+']);
    expect(last.upTo!.limit).toBe('under $100');
  });

  test('names bins of whole numbers by the numbers in them', () => {
    const chart = plot({ ...config, bins: { by: 'width', width: 5, from: 0 } }, numbers(...Array.from({ length: 40 }, (_, i) => i)));
    expect(names(chart).slice(0, 2)).toEqual(['0 to 4', '5 to 9']);
    expect(chart.bars[1]!.upTo).toEqual({ share: 0.25, limit: '9 or less' });
  });

  test('works out lines from every value, so bins never move them', () => {
    const lines = (bins?: DistributionChartConfig['bins']) =>
      plot({ ...config, bins, markers: { median: true, percentiles: [90, 25], average: true } }, hundred).lines;
    expect(lines().map(({ name, value }) => `${name} ${value}`)).toEqual([
      'Median 50',
      '25% ≤ 25.25',
      '90% ≤ 89.6',
      'Average 50',
    ]);
    expect(lines({ by: 'width', width: 25 }).map((line) => line.value)).toEqual(lines().map((line) => line.value));
    expect(lines().map((line) => line.at)).toEqual([5, 2.525, 8.96, 5]);
  });

  test('puts a line in the middle of the bar of its value, or between two', () => {
    const median = (...values: number[]) => plot({ ...config, markers: { median: true } }, numbers(...values)).lines[0]!.at;
    expect(median(1, 2, 3)).toBe(1.5);
    expect(median(1, 2)).toBe(1);
    // A value for each bar, though not whole.
    const single = plot({ ...config, bins: { by: 'value' }, markers: { median: true } }, numbers(0.5, 1.5, 9.5, 10.5));
    expect(single.lines[0]).toMatchObject({ value: '5.5', at: 2 });
    // In the tail, it's at the tail's bar.
    const tail = plot({ ...config, bins: { to: 2 }, markers: { median: true } }, numbers(1, 5, 6)).lines[0]!;
    expect(tail).toMatchObject({ value: '5', at: 2.5 });
  });

  test('counts text in the order of the query, or the largest first', () => {
    const rows = table({ total: 'text' }, ['S'], ['L'], ['M'], ['M'], ['M'], ['S'], ...Array.from({ length: 20 }, () => ['XL']));
    const chart = plot(config, rows);
    expect(chart.bars.map(({ name, count }) => [name, count])).toEqual([['S', 2], ['L', 1], ['M', 3], ['XL', 20]]);
    expect(names(plot({ ...config, sort: 'descending' }, rows))).toEqual(['XL', 'M', 'S', 'L']);
    expect(chart.ticks).toBeNull();
    // Codes that look like numbers stay text.
    expect(names(plot(config, table({ total: 'text' }, ['02139'], ['02139'])))).toEqual(['02139']);
  });

  test('warns about what it leaves out, too few values, and a cut-off result', () => {
    const { warnings, total } = plot(config, { ...numbers(1, null, 2, null), truncated: true });
    expect(total).toBe(2);
    expect(warnings).toEqual([
      'This shows only the first 4 rows. The query returns more, so the shape and any percentiles may be wrong.',
      '2 missing values in "total" are left out.',
      'There are only 2 values, too few to say much about how they spread out.',
    ]);
  });

  const counted = (...rows: (string | null)[][]) => table({ total: 'int4', n: 'int8' }, ...rows);
  const withCounts: DistributionChartConfig = { ...config, counts: { column: 'n' } };
  test.each<[string, DistributionChartConfig, ChartData, string]>([
    ['NaN', config, numbers(1, 'NaN'), '"total" contains "NaN"'],
    ['infinity', config, numbers(1, '-Infinity'), '"total" contains "-Infinity"'],
    ['dates', config, table({ total: 'date' }, ['2026-01-05']), 'use a bar chart'],
    ['lengths of time', config, table({ total: 'interval' }, ['01:00:00']), 'extract(epoch from total)'],
    ['no rows', config, numbers(), 'There are no rows to draw.'],
    ['only missing values', config, numbers(null, null), 'has no values to draw'],
    ['a negative count', withCounts, counted(['1', '2'], ['2', '-3']), 'counts.column: "n" contains "-3"'],
    ['part of a count', withCounts, counted(['1', '2.5']), '"n" contains "2.5"'],
    ['a missing count', withCounts, counted(['1', null]), '"n" has no value'],
    ['too many texts', config, table({ total: 'text' }, ...Array.from({ length: 51 }, (_, i) => [`t${i}`])), '51 different values'],
    ['bins for text', { ...config, bins: { by: 'value' } }, table({ total: 'text' }, ['a']), 'Bins only work with numbers'],
    ['lines for text', { ...config, markers: { median: true } }, table({ total: 'text' }, ['a']), 'Lines only work with numbers'],
    ['sorting numbers', { ...config, sort: 'descending' }, hundred, 'Only text can be sorted'],
    ['too many bins', { ...config, bins: { by: 'width', width: 0.1 } }, hundred, 'Make the bins wider'],
    ['too many values', { ...config, bins: { by: 'value' } }, numbers(...Array.from({ length: 201 }, (_, i) => i + 0.5)), 'Use ranges'],
    ['a missing column', { ...config, values: { column: 'price' } }, hundred, 'no column named "price"'],
  ])('explains %s', (_name, chart, rows, message) => {
    expect(resolveError(chart, rows)).toContain(message);
  });

  test.each([
    ['a width without bins by width', { bins: { width: 5 } }, 'bins.width: This only works when "by" is "width".'],
    ['a number of bins with a width', { bins: { by: 'width', count: 5 } }, 'bins.count: This only works when "by" is "count".'],
    ['an end before the start', { bins: { from: 5, to: 5 } }, 'bins.to: The last bin must end after'],
    ['a repeated percentile', { markers: { percentiles: [50, 50] } }, 'markers.percentiles[1]: 50 is already'],
    ['a percentile past the end', { markers: { percentiles: [100] } }, 'markers.percentiles[0]'],
  ])('refuses %s', (_name, settings, message) => {
    expect(problemsOf({ ...config, ...settings }).join()).toContain(message);
  });

  test('writes edges as short as they can be without changing any', () => {
    const edges = (from: number, width: number, format?: DistributionChartConfig['values']['format']) =>
      ticks(plot({ values: { column: 'total', format }, version: 1, type: 'distribution', bins: { by: 'width', width, from, to: from + 2 * width } }, numbers(from, from + width + 0.001))).slice(0, 3);
    const dollars = { type: 'currency', currency: 'USD' } as const;
    expect(edges(0, 0.5, dollars)).toEqual(['$0.00', '$0.50', '$1.00']);
    expect(edges(0, 10_000, dollars)).toEqual(['$0', '$10K', '$20K']);
    expect(edges(10_000, 250)).toEqual(['10,000', '10,250', '10,500']);
    expect(edges(1_000_000, 250_000)).toEqual(['1,000,000', '1,250,000', '1,500,000']);
    expect(edges(0, 0.005, { type: 'percent' })).toEqual(['0.0%', '0.5%', '1.0%']);
    // Decimals the format leaves out would make two edges look the same.
    expect(edges(0, 0.5, { type: 'number', decimals: 0 })).toEqual(['0.0', '0.5', '1.0']);
  });

  test('shows the numbers under the bars that fit, and always those of the tails', () => {
    const chart = plot({ ...config, bins: { by: 'width', width: 5, to: 90 } }, hundred);
    const shown = (slot: number) => shownTicks(chart.ticks!, slot).map((tick) => tick.text);
    expect(shown(40)).toHaveLength(19);
    expect(shown(8)).toEqual(['90+', '0', '25', '50', '75']);
    expect(shown(1)).toContain('90+');
  });

  type Drawn = {
    grid: { top: number };
    yAxis: { axisLabel: { formatter: (n: number) => string } };
    series: { type: string; data: (number | null)[]; itemStyle?: { color: string }; renderItem?: unknown }[];
  };
  const draw = (chart: DistributionChartConfig, rows = hundred) =>
    compileChart(plot(chart, rows), chartThemes.light) as unknown as Drawn;

  test('draws shares by default and counts if asked, in one color', () => {
    const shares = draw(config);
    expect(shares.series[0]!.data[0]).toBe(0.1);
    expect(shares.yAxis.axisLabel.formatter(0.1)).toBe('10%');
    expect(shares.series[0]!.itemStyle!.color).toBe(chartThemes.light.palette[0]);
    const counts = draw({ ...config, measure: 'count', color: 'negative' });
    expect(counts.series[0]!.data[0]).toBe(10);
    expect(counts.yAxis.axisLabel.formatter(10)).toBe('10');
    expect(counts.series[0]!.itemStyle!.color).toBe(chartThemes.light.negative);
  });

  test('draws its lines and labels as text, with room above the bars', () => {
    type Shape = { type: string; style: { text?: string; lineDash?: number[] } };
    const marks = (chart: DistributionChartConfig) => {
      const { renderItem } = draw(chart).series[1]! as unknown as { renderItem: (params: unknown) => { children: Shape[] } };
      return renderItem({ coordSys: { x: 0, y: 50, width: 800, height: 300 } }).children;
    };
    expect(marks(config).filter(({ type }) => type === 'line')).toEqual([]);
    const lined = { ...config, markers: { median: true, percentiles: [90] } };
    expect(marks(lined).filter(({ type }) => type === 'line')).toHaveLength(2);
    expect(marks(lined).map(({ style }) => style.text)).toContain('Median 50');
    expect(draw(lined).grid.top).toBeGreaterThan(draw(config).grid.top);
  });

  test('says what a bar holds in the tooltip, as text', () => {
    const tip = (chart: DistributionChartConfig, rows: ChartData, dataIndex: number) => {
      return distributionTooltipContent(plot(chart, rows), 'red', chartThemes.light, [{ seriesIndex: 0, dataIndex }]);
    };
    const bar = tip(config, hundred, 4) as HTMLElement;
    expect(bar.textContent).toBe('40 to under 50Share10.0%Count1050.0% are under 50');
    // The empty place before a tail says nothing.
    expect(tip({ ...config, bins: { by: 'width', width: 10, to: 90 } }, hundred, 9)).toBe('');
    const unsafe = tip(config, table({ total: 'text' }, ['<img src=x>']), 0) as HTMLElement;
    expect(unsafe.textContent).toContain('<img src=x>');
    expect(unsafe.querySelector('img')).toBeNull();
  });
});

describe('funnels', () => {
  const funnel: ChartConfig = { version: 1, type: 'funnel', stages: { column: 'step' }, value: { column: 'n' } };
  const data = (...rows: (string | null)[][]) => table({ step: 'text', n: 'int8' }, ...rows);
  const plot = (config: ChartConfig, rows: ChartData) => resolved(config, rows) as ResolvedFunnelChart;
  const labels = (config: ChartConfig, rows: ChartData) => {
    type Bars = { label: { formatter: (p: { dataIndex: number }) => string }; data: { value: number }[] };
    const option = compileChart(plot(config, rows), chartThemes.light) as unknown as {
      series: [{ data: number[] }, Bars];
      xAxis: { max: number };
      yAxis: { data: string[] };
    };
    const [spacer, series] = option.series;
    return {
      option,
      spacer,
      series,
      text: series.data.map((_, i) => series.label.formatter({ dataIndex: i })),
    };
  };

  test("keeps the query's order and each stage's own width, even when a step grows", () => {
    const rows = data(['Visit', '100'], ['Cart', '40'], ['Return', '60']);
    expect(plot(funnel, rows).stages.map((stage) => stage.name)).toEqual(['Visit', 'Cart', 'Return']);
    const { option, spacer, series, text } = labels(funnel, rows);
    expect(option.yAxis.data).toEqual(['Visit', 'Cart', 'Return']);
    expect(series.data.map((item) => item.value)).toEqual([100, 40, 60]);
    expect(option.xAxis.max).toBe(100);
    // Each stage is centered by an unseen bar before it.
    expect(spacer.data).toEqual([0, 30, 20]);
    const percent = (n: number) => n.toLocaleString(undefined, { style: 'percent', minimumFractionDigits: 1 });
    expect(text).toEqual([`100 (${percent(1)})`, `40 (${percent(0.4)})`, `60 (${percent(0.6)})`]);
    expect(labels({ ...funnel, labels: { percent: 'previous' } }, rows).text).toEqual([
      '100',
      `40 (${percent(0.4)})`,
      `60 (${percent(1.5)})`,
    ]);
    expect(labels({ ...funnel, labels: { percent: 'none' } }, rows).text[1]).toBe('40');
  });

  test('sorts by value only when asked, with empty stages last', () => {
    const chart = plot({ ...funnel, sort: 'descending' }, data(['a', '1'], ['b', null], ['c', '3']));
    expect(chart.stages.map((stage) => stage.name)).toEqual(['c', 'a', 'b']);
  });

  test('draws a stage without a value empty, with a warning', () => {
    const rows = data(['a', '5'], ['b', null], ['c', '2']);
    expect(plot(funnel, rows).warnings).toEqual(['1 stage without a value in "n" is drawn empty.']);
    const { series, text } = labels(funnel, rows);
    expect(series.data[1]!.value).toBe(0);
    expect(text[1]).toBe('No value');
  });

  test('uses one color for every stage unless asked', () => {
    const chart = plot(
      { ...funnel, stages: { column: 'step', colors: { b: 'red' } } },
      data(['a', '1'], ['b', '1'], ['c', '1']),
    );
    const colors = (
      compileChart(chart, chartThemes.light) as unknown as { series: { data: { itemStyle: { color: string } }[] }[] }
    ).series[1]!.data.map((item) => item.itemStyle.color);
    const first = chartThemes.light.palette[0]!;
    expect(colors).toEqual([first, 'red', first]);
  });

  test.each([
    ['repeated stages', data(['a', '1'], ['a', '2']), 'GROUP BY'],
    ['negative values', data(['a', '-1']), 'fewer than nothing'],
    ['text values', data(['a', 'lots']), "isn't a number"],
    ['too many stages', data(...Array.from({ length: 51 }, (_, i) => [String(i), '1'])), 'too many to follow'],
  ])('explains %s', (_name, rows, message) => {
    expect(resolveError(funnel, rows)).toContain(message);
  });

  test('compares each stage in the tooltip, as text', () => {
    const chart = plot(funnel, data(['<i>Visit</i>', '200'], ['Buy', '50']));
    const content = (i: number) =>
      funnelTooltipContent(chart, ['#000', '#000'], chartThemes.light, { dataIndex: i }) as HTMLElement;
    expect(content(0).querySelector('i')).toBeNull();
    expect(content(0).textContent).toContain('<i>Visit</i>');
    expect(content(0).textContent).not.toContain('Of the');
    expect(content(1).textContent).toContain('Of the first stage');
    expect(content(1).textContent).toContain('Of the stage before');
  });
});

describe('scatter plots', () => {
  const scatter: ScatterChartConfig = { version: 1, type: 'scatter', x: { column: 'x' }, y: { column: 'y' } };
  const data = (...rows: (string | null)[][]) =>
    table({ x: 'numeric', y: 'numeric', n: 'int8', g: 'text', who: 'text' }, ...rows);
  const plot = (config: ScatterChartConfig, rows: ChartData) => resolved(config, rows) as ResolvedScatterChart;

  test('draws one point per row, in one group unless colored by a column', () => {
    const chart = plot(
      { ...scatter, y: { column: 'y', label: 'Revenue' } },
      data(['1', '2', null, 'a', null], ['3', '4', null, 'b', null]),
    );
    expect(chart.groups).toHaveLength(1);
    expect(chart.groups[0]!.name).toBe('Revenue');
    expect(chart.groups[0]!.points.map(({ x, y }) => [x, y])).toEqual([
      [1, 2],
      [3, 4],
    ]);
    const grouped = plot(
      { ...scatter, colorBy: { column: 'g', names: { a: 'First' } } },
      data(['1', '2', null, 'a', null], ['3', '4', null, 'b', null], ['5', '6', null, 'a', null]),
    );
    expect(grouped.groups.map((group) => [group.name, group.points.length])).toEqual([
      ['First', 2],
      ['b', 1],
    ]);
  });

  test('warns about rows it skips and points it draws smallest', () => {
    const chart = plot(
      { ...scatter, size: { column: 'n' } },
      data(['1', '2', '5', null, null], [null, '2', '5', null, null], ['1', '3', null, null, null]),
    );
    expect(chart.warnings).toEqual([
      '1 row without "x" or "y" isn\'t shown.',
      '1 point without "n" is drawn at the smallest size.',
    ]);
    expect(chart.largestSize).toBe(5);
  });

  test('turns groups beyond the palette gray, with a warning', () => {
    const rows = data(...Array.from({ length: 9 }, (_, i) => ['1', '1', null, `g${i}`, null]));
    expect(plot({ ...scatter, colorBy: { column: 'g' } }, rows).warnings).toContain(
      '1 group beyond the first 8 is gray, because more colors would be hard to tell apart. Set "colors" to choose your own.',
    );
  });

  test.each([
    ['a missing column', { ...scatter, x: { column: 'nope' } }, data(['1', '1', null, null, null]), 'x.column:'],
    [
      'text in a number column',
      { ...scatter, y: { column: 'g' } },
      data(['1', '1', null, 'a', null]),
      "which isn't a number",
    ],
    [
      'negative sizes',
      { ...scatter, size: { column: 'n' } },
      data(['1', '1', '-2', null, null]),
      "can't be smaller than nothing",
    ],
    [
      'zero on a log scale',
      { ...scatter, x: { column: 'x', scale: 'log' as const } },
      data(['0', '1', null, null, null]),
      "log scale can't show zero",
    ],
    ['no points at all', scatter, data([null, '1', null, null, null]), 'no points to draw'],
  ])('explains %s', (_name, config, rows, message) => {
    expect(resolveError(config, rows)).toContain(message);
  });

  test('checks the settings', () => {
    expect(problemsOf({ ...scatter, x: { column: 'x', min: 5, max: 1 } })).toHaveLength(1);
    expect(problemsOf({ ...scatter, color: 'red', colorBy: { column: 'g' } })).toHaveLength(1);
  });

  test('sizes points by area', () => {
    const chart = plot(
      { ...scatter, size: { column: 'n' } },
      data(['1', '1', '100', null, null], ['2', '2', '25', null, null], ['3', '3', '0', null, null]),
    );
    const option = compileChart(chart, chartThemes.light) as unknown as {
      series: { symbolSize: (value: unknown, params: { dataIndex: number }) => number }[];
      graphic: { style: { text: string } }[];
    };
    const size = (i: number) => option.series[0]!.symbolSize(null, { dataIndex: i });
    expect([size(0), size(1), size(2)]).toEqual([40, 20, 4]);
    expect(option.graphic[0]!.style.text).toBe('Point size: n');
  });

  test('names the point in the tooltip, as text', () => {
    const chart = plot({ ...scatter, pointName: 'who' }, data(['1', '2', null, null, '<b>Shop</b>']));
    const content = scatterTooltipContent(chart, ['#000'], chartThemes.light, {
      seriesIndex: 0,
      dataIndex: 0,
    }) as HTMLElement;
    expect(content.querySelector('b')).toBeNull();
    expect(content.textContent).toContain('<b>Shop</b>');
    expect(content.textContent).toContain('2');
  });
});

describe('the tooltip', () => {
  const show = (data: ChartData) => {
    const chart = resolved(base, data);
    return tooltipContent(chart, ['#000'], chartThemes.light, [{ seriesIndex: 0, dataIndex: 0 }, { seriesIndex: 9, dataIndex: 0 }]) as HTMLElement;
  };

  test('shows exact values', () => {
    expect(show(table({ x: 'text', y: 'int8' }, ['a', '9007199254740993'])).textContent).toContain('9,007,199,254,740,993');
  });

  test('never turns data into HTML', () => {
    const content = show(table({ x: 'text', y: 'int8' }, ['<img src=x onerror=alert(1)>', '1']));
    expect(content.querySelector('img')).toBeNull();
    expect(content.textContent).toContain('<img src=x');
  });

  describe("with a series' own format", () => {
    const data = table({ x: 'text', y: 'numeric' }, ['a', '1234.56789']);
    /** The value the tooltip shows, with this format on the axis, and these labels on the series. */
    const value = (labels: SeriesConfig['labels'], axis?: ValueFormat) => {
      const chart = resolved({ ...base, y: [{ id: 'left', format: axis }], series: [{ type: 'line', column: 'y', labels }] }, data);
      const content = tooltipContent(chart, ['#000'], chartThemes.light, { seriesIndex: 0, dataIndex: 0 }) as HTMLElement;
      return content.querySelectorAll('span')[1]!.textContent;
    };

    test('writes values as the labels do, whatever the axis has', () => {
      const three = { show: true, format: { type: 'number', decimals: 3 } } as const;
      expect(value(three)).toBe('1,234.568');
      expect(value(three, { type: 'number', decimals: 0 })).toBe('1,234.568');
    });

    test("doesn't shorten them", () => {
      expect(value({ show: true, format: { type: 'number', decimals: 1, compact: true } })).toBe('1,234.6');
    });

    test("uses the axis' format when the series has none", () => {
      expect(value({ show: true }, { type: 'number', decimals: 2 })).toBe('1,234.57');
      expect(value(undefined, { type: 'number', decimals: 2 })).toBe('1,234.57');
    });

    test("applies whether or not the values are written on the chart", () => {
      const format = { type: 'number', decimals: 3 } as const;
      expect(value({ format }, { type: 'number', decimals: 2 })).toBe('1,234.568');
      expect(value({ show: false, format }, { type: 'number', decimals: 2 })).toBe('1,234.568');
    });
  });
});

describe('editing help', () => {
  const schema = chartJsonSchema() as JsonSchema;
  /** Suggestions at the | in the text. */
  const suggest = (text: string) => {
    const pos = text.indexOf('|');
    const state = EditorState.create({ doc: text.replace('|', ''), extensions: [json()] });
    const result = completeConfig(schema, ['week', 'revenue'])(new CompletionContext(state, pos, true));
    return result?.options.map((option) => option.label) ?? [];
  };

  test('suggests fields that are not there yet', () => {
    expect(suggest('{"version": 1, |}')).toContain('"series"');
    expect(suggest('{"version": 1, |}')).not.toContain('"version"');
    expect(suggest('{"x": {|}}')).toContain('"column"');
    expect(suggest('{"series": [{"type": "line", "line": {"|"}}]}')).toContain('"curve"');
    expect(suggest('{"y": [{"format": {|}}]}')).toContain('"currency"');
  });

  test('suggests values and columns', () => {
    expect(suggest('{"series": [{"type": |}]}')).toEqual(['"bar"', '"line"']);
    expect(suggest('{"series": [{"type": "|"}]}')).toEqual(['"bar"', '"line"']);
    expect(suggest('{"x": {"column": "|"}}')).toEqual(['"week"', '"revenue"']);
    expect(suggest('{"zoom": |}')).toEqual(['true', 'false']);
  });

  test('finds where a problem is', () => {
    const doc = '{"x": {"column": "nope"}, "series": [{"type": "bar"}, {"typ": 1}]}';
    const state = EditorState.create({ doc, extensions: [json()] });
    const at = (path: (string | number)[]) => {
      const { from, to } = locatePath(state, path);
      return doc.slice(from, to);
    };
    expect(at(['x', 'column'])).toBe('"nope"');
    expect(at(['x'])).toBe('"x"');
    expect(at(['series', 1, 'typ'])).toBe('1');
    expect(locateSyntaxError(state)).toBeNull();
    expect(locateSyntaxError(EditorState.create({ doc: '{"a": }', extensions: [json()] }))).not.toBeNull();
  });
});

describe('what only ClickHouse gives', () => {
  const line: ChartConfig = { version: 1, type: 'series', x: { column: 'day' }, series: [{ type: 'line', column: 'rate' }] };
  const types = { day: 'date', rate: 'float64' };

  test('every example draws the same with its names for types', () => {
    const names: Record<string, string> = {
      ...{ int2: 'int16', int4: 'int32', int8: 'uint64', float4: 'float32', float8: 'float64', numeric: 'decimal' },
      ...{ text: 'string', varchar: 'string', bool: 'bool', date: 'date32', timestamp: 'datetime64', timestamptz: 'datetime' },
    };
    expect(examples.length).toBeGreaterThan(10);
    for (const { config, data } of examples) {
      const columns = data.columns.map(({ name, type }) => ({ name, type: names[type]! }));
      expect(columns.every(({ type }) => type)).toBe(true);
      // As text, since a chart also has functions, which are never equal.
      expect(JSON.stringify(resolveChart(config, { ...data, columns }))).toBe(JSON.stringify(resolveChart(config, data)));
    }
  });

  test('times with up to 9 decimals of a second', () => {
    expect(parseTime('2026-01-02 03:04:05.123456789')).toBe(Date.UTC(2026, 0, 2, 3, 4, 5, 123));
    expect(parseTime('2026-01-02 03:04:05.1234567890')).toBeNull();
  });

  test.each([
    ['nan', 'dividing zero by zero'],
    ['inf', 'dividing by zero'],
    ['-inf', 'dividing by zero'],
  ])('%s says where it comes from, and how to leave it empty', (value, from) => {
    const data = table(types, ['2026-01-01', '1'], ['2026-01-02', value]);
    const advice = `"rate" contains "${value}", which comes from ${from}. Divide by nullIf(…, 0) to leave it empty.`;
    const rate = { column: 'rate' };
    const configs: ChartConfig[] = [
      line,
      { version: 1, type: 'pie', slices: { column: 'day' }, value: rate },
      { version: 1, type: 'distribution', values: rate },
      { version: 1, type: 'scatter', x: rate, y: rate },
      { version: 1, type: 'number', value: rate, over: { column: 'day' } },
      { version: 1, type: 'treemap', tiles: { column: 'day' }, value: rate },
    ];
    for (const config of configs) {
      expect(resolveError(config, data), config.type).toContain(advice);
    }
  });

  test('a row of totals is left out of charts, which say so, and kept apart in tables', () => {
    const data = { ...table(types, ['2026-01-01', '1'], ['2026-01-02', '2']), totals: ['1970-01-01', '3'] };
    const chart = resolved(line, data);
    expect(chart.type === 'series' && chart.series[0]!.points).toHaveLength(2);
    expect(chart.warnings).toEqual(['This chart leaves out the row from WITH TOTALS.']);
    expect(resolved(line, table(types, ['2026-01-01', '1'])).warnings).toEqual([]);

    const columns = [{ column: 'rate', format: { type: 'currency' as const, currency: 'USD' } }, { column: 'day' }];
    const shown = resolveChart({ version: 1, type: 'table', columns }, data);
    expect(shown.ok && shown.value.type === 'table' && [shown.value.rows.length, shown.value.totals, shown.value.warnings]).toEqual([
      2,
      ['$3.00', '1970-01-01'],
      [],
    ]);
  });

  test('text that holds numbers isn’t sent to a cast that would round it', () => {
    const config: ChartConfig = { version: 1, type: 'distribution', values: { column: 'a' }, bins: { count: 2 } };
    expect(resolveError(config, table({ a: 'string' }, ['1.5']))).toMatch(/turn them into numbers in the SQL\.$/);
    expect(resolveError(config, table({ a: 'text' }, ['1.5']))).toMatch(/such as with a::numeric\.$/);
  });
});
