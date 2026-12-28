import { canCompare, compare, type Comparison, type Sample, type Test } from './abTest';
import {
  numberTests,
  type AbTestChartConfig,
  type ChartConfig,
  type ColorRuleConfig,
  type DistributionChartConfig,
  type ShadeConfig,
  type FunnelChartConfig,
  type MatrixChartConfig,
  type NumberChartConfig,
  type PieChartConfig,
  type ScatterChartConfig,
  type SeriesChartConfig,
  type SeriesConfig,
  type TableChartConfig,
  type TableColumnConfig,
  type TreemapChartConfig,
  type ValueFormat,
  type YAxisConfig,
} from './config';
import {
  average,
  countValues,
  decimalsOf,
  makeBars,
  maxBars,
  percentile,
  tidy,
  type Bins,
  type Counted,
} from './distribution';
import { formatTime, numberFormatter, parseNumber, parseTime, timePatternFor } from './format';
import { placeHighlights, type Highlights } from './highlights';
import type { Checked, Problem } from './validate';

/** The shape that queries return. */
export interface ChartData {
  /** Types are the database's own, such as "int8" in Postgres or "int64" in BigQuery. */
  columns: { name: string; type: string }[];
  /** Values as the database prints them. Null means NULL. */
  rows: (string | null)[][];
  /** The row that ClickHouse's WITH TOTALS adds, which isn't among the rows. */
  totals?: (string | null)[];
  /** Whether the query result was cut off at a limit. */
  truncated?: boolean;
}

/** A chart with its data in place, independent of any charting library. */
export type ResolvedChart =
  | ResolvedSeriesChart
  | ResolvedPieChart
  | ResolvedTreemap
  | ResolvedScatterChart
  | ResolvedFunnelChart
  | ResolvedDistribution
  | ResolvedAbTest
  | ResolvedTable
  | ResolvedMatrix
  | ResolvedNumberChart;

/** The charts that ECharts draws whole. Tables, matrices, numbers, and the results of A/B tests are real text. */
export type DrawnChart = Exclude<ResolvedChart, ResolvedAbTest | ResolvedTable | ResolvedMatrix | ResolvedNumberChart>;

/** One value, with what it's compared with. See docs/specs/20261224083031-number-chart.md. */
export interface ResolvedNumberChart {
  type: 'number';
  config: NumberChartConfig;
  /** The value as shown, such as "$1,240", or null for NULL, which shows "No value". */
  text: string | null;
  value: number | null;
  /** Which row it's from, such as "Mar 2026", with an over column. */
  place: string | null;
  comparison: NumberComparison | null;
  /** The values up to the latest, which is the last of them. */
  history: NumberHistory | null;
  warnings: string[];
}

export interface NumberHistory {
  /** Whether the points are placed by time. Otherwise they're evenly spaced. */
  time: boolean;
  points: HistoryPoint[];
}

export interface HistoryPoint {
  /** A time, or the point's place in order. */
  x: number;
  /** Null for NULL, which is a gap in the line. */
  y: number | null;
  /** Such as "Mar 2026". */
  place: string;
  /** The value as the database printed it. */
  text: string | null;
}

export interface NumberComparison {
  /** What it's compared with, such as "the previous month", "the previous record", or "target". */
  label: string;
  /** As shown, or null if there's nothing to compare with. */
  text: string | null;
  /** Null unless both numbers are there. */
  change: NumberChange | null;
}

export interface NumberChange {
  direction: 'up' | 'down' | 'same';
  /** With its sign, such as "+$140" or "−2.1 pts". */
  difference: string;
  /** Without a sign, such as "12.7%". Null where the comparison is 0 or below, which would mislead. */
  percent: string | null;
  /** The arrow's color: up is positive unless the config says otherwise. Null with no change, or with neither. */
  tone: 'positive' | 'negative' | null;
}

export interface ResolvedMatrix {
  type: 'matrix';
  config: MatrixChartConfig;
  /** What each cell holds, such as "Sum of revenue". */
  valueHeading: string;
  rowHeading: string;
  columnHeading: string;
  /** The values of the rows column, and of the columns column: null is a value like any other. */
  rows: (string | null)[];
  columns: (string | null)[];
  /** By row, then column. */
  cells: MatrixCell[][];
  /** With totals: one for each row, one for each column, and one for everything. */
  totals: { label: string; rows: MatrixCell[]; columns: MatrixCell[]; all: MatrixCell } | null;
  shadeKey: ShadeKey | null;
  warnings: string[];
}

export interface MatrixCell {
  /** As shown. Null for an empty cell, which is blank. */
  text: string | null;
  value: number | null;
  /** How strongly it's shaded, from 0 to 1, if at all. */
  shade: number | null;
  /** The color it's shaded in, if its scale has more than one. */
  shadeColor?: ShadeColor;
}

export type ShadeColor = 'positive' | 'negative';

/** Says what a two-color scale's colors mean, when the values' signs don't. */
export interface ShadeKey {
  /** The table column it's for. */
  column?: string;
  /** The middle, formatted as the values are. */
  middle: string;
  above: ShadeColor;
  below: ShadeColor;
}

const summaryNames = { sum: 'Sum', average: 'Average', count: 'Count', min: 'Minimum', max: 'Maximum' } as const;

/** The most rows and columns a matrix shows, to stay readable. */
export const maxMatrixRows = 200;
export const maxMatrixColumns = 50;

export interface ResolvedTable {
  type: 'table';
  config: TableChartConfig;
  columns: TableColumn[];
  /** In the query's order. Sorting is up to the view. */
  rows: TableCell[][];
  /** The row from WITH TOTALS, as shown. It isn't sorted, colored, or counted with the rows. */
  totals: (string | null)[] | null;
  /** The starting sort: a place in columns, or null for the query's order. */
  sort: { column: number; direction: 'ascending' | 'descending' } | null;
  shadeKeys: ShadeKey[];
  warnings: string[];
}

export interface TableColumn {
  name: string;
  heading: string;
  align: 'left' | 'center' | 'right';
  width: number | null;
  /** The color of its scale, if shaded: null for the first chart color. */
  shade: { color: string | null } | null;
}

export interface TableCell {
  /** As shown, formatted if asked. Null means NULL. */
  text: string | null;
  /** What it sorts by: a number for numbers and times, the text otherwise. */
  key: number | string | null;
  /** From the first color rule that passes for this cell. */
  background: string | null;
  color: string | null;
  /** How strongly it's shaded, from 0 to 1, if its column is and no rule colors it. */
  shade: number | null;
  /** The color it's shaded in, if its scale has more than one. */
  shadeColor?: ShadeColor;
}

export interface ResolvedSeriesChart {
  type: 'series';
  config: SeriesChartConfig;
  x: ResolvedX;
  axes: YAxisConfig[];
  series: ResolvedSeries[];
  /** Its highlights, placed on the data. */
  highlights: Highlights;
  warnings: string[];
}

export type ResolvedX =
  | {
      type: 'category';
      labels: string[];
      /** What each label stands for, as Postgres printed it. */
      texts: (string | null)[];
    }
  | { type: 'time' | 'number'; label: (value: number) => string };

export interface ResolvedSeries {
  name: string;
  /** For a split series, the value it's for. NULL is "null", as in configs. */
  group: string | null;
  config: SeriesConfig;
  /** An index into the chart's axes. */
  axis: number;
  /** A color from the config, if it has one for this series. */
  color: string | null;
  points: Point[];
}

/** How a series' values are written, in its labels and in the tooltip: in its own format, or else as its axis is. */
export function seriesFormat(chart: ResolvedSeriesChart, { config, axis }: ResolvedSeries): ValueFormat | undefined {
  return config.labels?.format ?? chart.axes[axis]!.format;
}

export interface Point {
  /** For categories, an index into the labels. */
  x: number;
  /** Null where the value is missing. */
  y: number | null;
  /** The value as the database printed it. */
  text: string | null;
}

export interface ResolvedPieChart {
  type: 'pie';
  config: PieChartConfig;
  slices: Slice[];
  /** The sum of the values, for working out shares. */
  total: number;
  warnings: string[];
}

export interface Slice {
  name: string;
  value: number;
  /** The value as the database printed it. */
  text: string;
  /** A color from the config, if it has one for this slice. */
  color: string | null;
}

export interface ResolvedTreemap {
  type: 'treemap';
  config: TreemapChartConfig;
  /** The largest first. One group for every tile, unless the config groups them. */
  groups: TileGroup[];
  /** The sum of the values, for working out shares. */
  total: number;
  warnings: string[];
}

export interface TileGroup {
  name: string;
  /** A color from the config, if it has one for this group. */
  color: string | null;
  /** The sum of its tiles, which its area stands for. */
  total: number;
  /** The largest first. */
  tiles: Tile[];
}

export interface Tile {
  name: string;
  value: number;
  /** The value as the database printed it. */
  text: string;
}

export interface ResolvedFunnelChart {
  type: 'funnel';
  config: FunnelChartConfig;
  /** From the top, in the order they're drawn. */
  stages: Stage[];
  /** The largest value, which the widest stage stands for. */
  largest: number;
  warnings: string[];
}

export interface Stage {
  name: string;
  /** Null where the row has no value: the stage is drawn empty. */
  value: number | null;
  /** The value as the database printed it. */
  text: string | null;
  /** A color from the config, if it has one for this stage. */
  color: string | null;
}

export interface ResolvedDistribution {
  type: 'distribution';
  config: DistributionChartConfig;
  /** From left to right. */
  bars: DistributionBar[];
  /** How many places for a bar there are, including the empty ones that set a tail apart. */
  slots: number;
  /** What's written under the bars. Only for numbers: each of the others is named by its value. */
  ticks: DistributionTick[] | null;
  /** The median, percentiles, and average, if they're on. */
  lines: DistributionLine[];
  /** How many values there are in all. */
  total: number;
  /** The smallest and largest value, as written. Null for text. */
  range: { from: string; to: string } | null;
  warnings: string[];
}

export interface DistributionBar {
  /** Its place, counted from the left. */
  slot: number;
  /** The values it holds, such as "$20 to under $30". */
  name: string;
  count: number;
  /** Its part of all values, from 0 to 1. */
  share: number;
  /** How much of the whole is in it and the bars before it, such as 0.5 "under $30". Null where that says nothing new. */
  upTo: { share: number; limit: string } | null;
}

export interface DistributionTick {
  text: string;
  /** Where it is, in slots from the left edge. The middle of the first slot is 0.5. */
  at: number;
  /** For showing only some: those whose rank is a multiple of 2, 5, or 10. Null for a tail, which always shows. */
  rank: number | null;
}

export interface DistributionLine {
  kind: 'median' | 'percentile' | 'average';
  /** Such as "Median", or "90% ≤". */
  name: string;
  value: string;
  /** Where it is, in slots from the left edge. */
  at: number;
}

export interface ResolvedAbTest {
  type: 'ab-test';
  config: AbTestChartConfig;
  /** The names of the steps. The first is everyone. */
  steps: string[];
  /** Which step is tested. */
  goal: number;
  /** Control, then the variants in the query's order. */
  groups: AbTestGroup[];
  /** How the variants were compared with control, with every default filled in. */
  test: Test;
  /** Digits after the decimal point that tell the rates apart. */
  decimals: number;
  warnings: string[];
}

export interface AbTestGroup {
  name: string;
  /** Its own color, from the config. */
  color: string | null;
  /** How many reached each step. */
  counts: number[];
  /** The share of the group that reached each step. Null if nobody's in it. */
  shares: (number | null)[];
  /** How it compares with control. "too-few" if there aren't enough people to say, and null for control itself. */
  result: Comparison | 'too-few' | null;
}

export interface ResolvedScatterChart {
  type: 'scatter';
  config: ScatterChartConfig;
  /** Whether X holds dates and times, rather than numbers. */
  xTime: boolean;
  /** Writes an X value as the axis and tooltip show it. */
  xLabel: (value: number) => string;
  /** One group for each value of the color column, or one group for every point. */
  groups: ScatterGroup[];
  /** The largest size, which the biggest point stands for. Null without a size column. */
  largestSize: number | null;
  warnings: string[];
}

export interface ScatterGroup {
  name: string;
  /** A color from the config, if it has one for this group. */
  color: string | null;
  points: ScatterPoint[];
}

export interface ScatterPoint {
  x: number;
  y: number;
  /** Null without a size column, or where the row has no size. */
  size: number | null;
  /** The values as the database printed them. */
  xText: string;
  yText: string;
  sizeText: string | null;
  /** From the point name column, if there is one. */
  name: string | null;
}

export const maxSeries = 50;
/** Beyond this, most tiles of a treemap are too small to read. */
export const maxTiles = 200;
/** Tiles with less of the whole than this may be too small to see: a few pixels at most. */
const tinyShare = 0.0001;
/** How many chart colors there are, unless an organization adds more. */
export const paletteSize = 8;
/** Types that hold dates, and those that hold numbers, by Postgres's names, BigQuery's, ClickHouse's, and MongoDB's. */
export const timeTypes = new Set(['date', 'timestamp', 'timestamptz', 'datetime', 'date32', 'datetime64']);
export const numericTypes = new Set([
  ...['int2', 'int4', 'int8', 'float4', 'float8', 'numeric'],
  ...['int64', 'float64', 'bignumeric'],
  // Except for int8 and int64, which are above. ClickHouse's int8 is smaller than Postgres's.
  ...['int16', 'int32', 'int128', 'int256', 'uint8', 'uint16', 'uint32', 'uint64', 'uint128', 'uint256'],
  ...['float32', 'bfloat16', 'decimal'],
  // MongoDB's, except for decimal, which is above.
  ...['int', 'long', 'double'],
]);

/** Collects problems, so that someone sees all of them at once. */
class Unresolvable extends Error {
  problems: Problem[];
  constructor(...problems: Problem[]) {
    super(problems[0]?.message);
    this.problems = problems;
  }
}

/**
 * Step 2: matches a config to the data. It never sums, drops, or fills in rows
 * silently. Things past the number of chart colors are gray, with a warning.
 */
export function resolveChart(config: ChartConfig, data: ChartData, colorCount = paletteSize): Checked<ResolvedChart> {
  const chart = resolveRows(config, data, colorCount);
  if (chart.ok && data.totals && chart.value.type !== 'table') {
    // As one more bar or slice, it would double the sum.
    chart.value.warnings.push('This chart leaves out the row from WITH TOTALS.');
  }
  return chart;
}

function resolveRows(config: ChartConfig, data: ChartData, colorCount: number): Checked<ResolvedChart> {
  try {
    switch (config.type) {
      case 'series':
        return { ok: true, value: resolve(config, data, colorCount) };
      case 'pie':
        return { ok: true, value: resolvePie(config, data, colorCount) };
      case 'treemap':
        return { ok: true, value: resolveTreemap(config, data, colorCount) };
      case 'scatter':
        return { ok: true, value: resolveScatter(config, data, colorCount) };
      case 'funnel':
        return { ok: true, value: resolveFunnel(config, data) };
      case 'distribution':
        return { ok: true, value: resolveDistribution(config, data) };
      case 'ab-test':
        return { ok: true, value: resolveAbTest(config, data) };
      case 'table':
        return { ok: true, value: resolveTable(config, data) };
      case 'matrix':
        return { ok: true, value: resolveMatrix(config, data) };
      case 'number':
        return { ok: true, value: resolveNumber(config, data) };
    }
  } catch (error) {
    if (error instanceof Unresolvable) {
      return { ok: false, problems: error.problems };
    }
    throw error;
  }
}

/** Finds columns by name, collecting problems with them. */
function columnFinder(data: ChartData, problems: Problem[]) {
  return (name: string, path: Problem['path']) => {
    const matches = data.columns.flatMap((column, i) => (column.name === name ? [i] : []));
    if (matches.length === 0) {
      const available = data.columns.map((column) => column.name).join(', ');
      problems.push({ path, message: `The result has no column named "${name}". It has: ${available}.` });
    } else if (matches.length > 1) {
      problems.push({
        path,
        message: `The result has ${matches.length} columns named "${name}". Give them different names in the SQL with AS.`,
      });
    }
    return matches[0] ?? -1;
  };
}

function resolve(config: SeriesChartConfig, data: ChartData, colorCount: number): ResolvedSeriesChart {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const xColumn = find(config.x.column, ['x', 'column']);
  const columns = config.series.map((item, i) => ({
    y: find(item.column, ['series', i, 'column']),
    split: item.splitBy ? find(item.splitBy.column, ['series', i, 'splitBy', 'column']) : null,
  }));
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }

  const warnings = initialWarnings(data);
  const axes = config.y ?? [{ id: 'default' }];
  const { x, positions } = resolveX(config, data, xColumn, warnings);
  // Points follow the order of the X axis, or the query's order if it has none.
  const order = data.rows.map((_, i) => i).filter((i) => positions[i] !== null);
  if (x.type !== 'category' && config.x.sort !== 'none') {
    const direction = config.x.sort === 'descending' ? -1 : 1;
    order.sort((a, b) => direction * (positions[a]! - positions[b]!));
  }

  const series: ResolvedSeries[] = [];
  const names = new Map<string, number>();
  config.series.forEach((item, i) => {
    const { y, split } = columns[i]!;
    const groups = new Map<string | null, number[]>();
    if (split === null) {
      groups.set(null, order);
    } else {
      // Group in the query's order, so that colors don't depend on sorting.
      for (const row of data.rows) {
        groups.set(row[split]!, []);
      }
      for (const row of order) {
        groups.get(data.rows[row]![split]!)!.push(row);
      }
    }
    if (series.length + groups.size > maxSeries) {
      throw new Unresolvable({
        path: ['series', i, ...(split === null ? [] : ['splitBy', 'column'])],
        message: `This makes more than ${maxSeries} series, which is too many to read. Split by a column with fewer values, or filter the query.`,
      });
    }
    const axis = Math.max(0, axes.findIndex((a) => a.id === item.axis));
    for (const [group, rows] of groups) {
      const key = group ?? 'null';
      const own = item.name ?? item.column;
      let name = own;
      if (split !== null) {
        const groupName = item.splitBy?.names?.[key] ?? key;
        name = config.series.length > 1 ? `${own} · ${groupName}` : groupName;
      }
      // Charting libraries tell series apart by name, so make each one unique.
      const uses = (names.get(name) ?? 0) + 1;
      names.set(name, uses);
      series.push({
        name: uses > 1 ? `${name} (${uses})` : name,
        group: split === null ? null : key,
        config: item,
        axis,
        color: (split === null ? item.color : item.splitBy?.colors?.[key]) ?? null,
        points: rows.map((row) => readPoint(data.rows[row]![y]!, positions[row]!, i, item.column, axes[axis]!)),
      });
    }
  });

  warnAboutGray(series, config.colors, 'series', 'series', colorCount, warnings);
  series.forEach((item) => checkRepeats(item, x, config, warnings));
  const chart = { type: 'series' as const, config, x, axes, series, warnings };
  return { ...chart, highlights: placeHighlights(chart) };
}

function resolveX(config: SeriesChartConfig, data: ChartData, column: number, warnings: string[]) {
  const { type = 'auto', sort = 'none', format } = config.x;
  const texts = data.rows.map((row) => row[column]!);
  const holdsTimes = timeTypes.has(data.columns[column]!.type);
  const hasBars = config.series.some((item) => item.type === 'bar');
  const chosen = type === 'auto' ? (holdsTimes && !hasBars ? 'time' : 'category') : type;

  if (format?.type === 'date' && !holdsTimes && chosen !== 'time') {
    throw new Unresolvable({
      path: ['x', 'format'],
      message: `"${config.x.column}" doesn't hold dates, so it can't have a date format.`,
    });
  }
  const numbers = format && format.type !== 'date' ? numberFormatter(format) : null;

  if (chosen === 'category') {
    const times = holdsTimes ? texts.flatMap((text) => (text === null ? [] : (parseTime(text) ?? []))) : [];
    const pattern = format?.type === 'date' ? format.pattern : timePatternFor(times);
    const label = (text: string | null) => {
      if (text === null) {
        return 'null';
      }
      const time = holdsTimes ? parseTime(text) : null;
      if (time !== null) {
        return formatTime(time, pattern);
      }
      return numbers && parseNumber(text) !== null ? numbers(text) : text;
    };
    const categories = [...new Set(texts)];
    if (sort !== 'none') {
      categories.sort((a, b) => (sort === 'descending' ? -1 : 1) * compareText(a, b, holdsTimes));
    }
    const index = new Map(categories.map((text, i) => [text, i]));
    const x: ResolvedX = { type: 'category', labels: categories.map(label), texts: categories };
    return { x, positions: texts.map((text): number | null => index.get(text)!) };
  }

  const parse = chosen === 'time' ? parseTime : parseNumber;
  const positions = texts.map((text) => {
    const value = text === null ? null : parse(text);
    if (text !== null && value === null) {
      const kind = chosen === 'time' ? 'a date' : 'a number';
      throw new Unresolvable({
        path: ['x', 'column'],
        message: `"${config.x.column}" contains ${quote(text)}, which isn't ${kind}. Use the "category" type instead.`,
      });
    }
    return value;
  });
  const missing = positions.filter((position) => position === null).length;
  if (missing > 0) {
    warnings.push(`${count(missing, 'row')} without a value in "${config.x.column}" can't be placed on the chart.`);
  }
  let label: (value: number) => string;
  if (chosen === 'time') {
    const known = positions.filter((position) => position !== null);
    const pattern = format?.type === 'date' ? format.pattern : timePatternFor(known);
    label = (value) => formatTime(value, pattern);
  } else {
    label = numbers ?? numberFormatter();
  }
  const x: ResolvedX = { type: chosen, label };
  return { x, positions };
}

function compareText(a: string | null, b: string | null, holdsTimes: boolean): number {
  if (a === null || b === null) {
    return a === b ? 0 : a === null ? 1 : -1;
  }
  const parse = holdsTimes ? parseTime : parseNumber;
  const [left, right] = [parse(a), parse(b)];
  return left !== null && right !== null ? left - right : a.localeCompare(b);
}

function readPoint(text: string | null, x: number, series: number, column: string, axis: YAxisConfig): Point {
  if (text === null) {
    return { x, y: null, text };
  }
  const y = parseNumber(text);
  if (y === null) {
    throw new Unresolvable({
      path: ['series', series, 'column'],
      message: notANumber(column, text),
    });
  }
  if (axis.scale === 'log' && y <= 0) {
    throw new Unresolvable({
      path: ['series', series, 'column'],
      message: `"${column}" contains ${text}, and a log scale can't show zero or negative values.`,
    });
  }
  return { x, y, text };
}

/** Looks for several values at the same place in one series. */
function checkRepeats(series: ResolvedSeries, x: ResolvedX, config: SeriesChartConfig, warnings: string[]) {
  const seen = new Map<number, number>();
  for (const point of series.points) {
    seen.set(point.x, (seen.get(point.x) ?? 0) + 1);
  }
  const repeated = [...seen].find(([, times]) => times > 1);
  if (!repeated) {
    return;
  }
  const [position, times] = repeated;
  const place = x.type === 'category' ? x.labels[position]! : x.label(position);
  if (x.type === 'category') {
    const fix = series.config.splitBy
      ? 'Add up the rows in the SQL with GROUP BY.'
      : 'Add up the rows in the SQL with GROUP BY, or use "splitBy" to draw a series for each group.';
    throw new Unresolvable({
      path: ['x', 'column'],
      message: `"${series.name}" has ${times} rows for ${quote(place)} in "${config.x.column}", but can only show one. ${fix}`,
    });
  }
  warnings.push(`"${series.name}" has several values at the same place, such as ${times} at ${place}.`);
}

/** What to say about a value that a chart can't draw as a number. */
function notANumber(column: string, text: string, otherwise = "which isn't a number"): string {
  // As ClickHouse writes them. Postgres gives NULL or an error where it gives these.
  const from = { nan: 'dividing zero by zero', inf: 'dividing by zero', '-inf': 'dividing by zero' }[text];
  return from
    ? `"${column}" contains ${quote(text)}, which comes from ${from}. Divide by nullIf(…, 0) to leave it empty.`
    : `"${column}" contains ${quote(text)}, ${otherwise}.`;
}

function initialWarnings(data: ChartData): string[] {
  return data.truncated ? ['The query result was cut off at a limit, so this chart is incomplete.'] : [];
}

/** Things beyond the palette are gray, unless the config gives them colors. */
function warnAboutGray(
  items: { color: string | null }[],
  colors: string[] | undefined,
  one: string,
  many: string,
  colorCount: number,
  warnings: string[],
) {
  const plain = items.filter((item, i) => i >= colorCount && !item.color && !colors?.[i]).length;
  if (plain > 0) {
    warnings.push(
      `${count(plain, one, many)} beyond the first ${colorCount} ${plain === 1 ? 'is' : 'are'} gray, because more colors would be hard to tell apart. Set "colors" to choose your own.`,
    );
  }
}

function resolvePie(config: PieChartConfig, data: ChartData, colorCount: number): ResolvedPieChart {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const nameColumn = find(config.slices.column, ['slices', 'column']);
  const valueColumn = find(config.value.column, ['value', 'column']);
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }
  const warnings = initialWarnings(data);
  if (data.rows.length > maxSeries) {
    throw new Unresolvable({
      path: ['slices', 'column'],
      message: `This makes ${data.rows.length.toLocaleString()} slices, which is too many to read. A pie works best with a few, so group the rest in the SQL.`,
    });
  }

  const seen = new Set<string | null>();
  const names = new Map<string, number>();
  let empty = 0;
  const slices: Slice[] = [];
  for (const row of data.rows) {
    const key = row[nameColumn]!;
    if (seen.has(key)) {
      throw new Unresolvable({
        path: ['slices', 'column'],
        message: `"${config.slices.column}" has several rows for ${quote(key ?? 'null')}, but each slice can only have one. Add up the rows in the SQL with GROUP BY.`,
      });
    }
    seen.add(key);
    const text = row[valueColumn]!;
    if (text === null) {
      empty++;
      continue;
    }
    const value = parseNumber(text);
    if (value === null) {
      throw new Unresolvable({ path: ['value', 'column'], message: notANumber(config.value.column, text) });
    }
    if (value < 0) {
      throw new Unresolvable({
        path: ['value', 'column'],
        message: `"${config.value.column}" contains ${text}, and a pie can't show negative values. Use a bar chart instead.`,
      });
    }
    const name = key ?? 'null';
    // Charting libraries tell slices apart by name, so make each one unique.
    const shown = config.slices.names?.[name] ?? name;
    const uses = (names.get(shown) ?? 0) + 1;
    names.set(shown, uses);
    slices.push({ name: uses > 1 ? `${shown} (${uses})` : shown, value, text, color: config.slices.colors?.[name] ?? null });
  }
  if (empty > 0) {
    warnings.push(`${count(empty, 'row')} without a value in "${config.value.column}" ${empty === 1 ? "isn't" : "aren't"} shown.`);
  }
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  if (total === 0) {
    throw new Unresolvable({ path: ['value', 'column'], message: `Every value in "${config.value.column}" is zero or missing, so there's no pie to draw.` });
  }
  if (config.sort && config.sort !== 'none') {
    const direction = config.sort === 'descending' ? -1 : 1;
    slices.sort((a, b) => direction * (a.value - b.value));
  }
  warnAboutGray(slices, config.colors, 'slice', 'slices', colorCount, warnings);
  return { type: 'pie', config, slices, total, warnings };
}

function resolveTreemap(config: TreemapChartConfig, data: ChartData, colorCount: number): ResolvedTreemap {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const nameColumn = find(config.tiles.column, ['tiles', 'column']);
  const valueColumn = find(config.value.column, ['value', 'column']);
  const groupColumn = config.groupBy ? find(config.groupBy.column, ['groupBy', 'column']) : null;
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }
  const warnings = initialWarnings(data);

  const seen = new Set<string>();
  const names = new Map<string, number>();
  const groups = new Map<string | null, TileGroup>();
  let empty = 0;
  let tiles = 0;
  for (const row of data.rows) {
    const key = row[nameColumn]!;
    const groupKey = groupColumn === null ? null : row[groupColumn]!;
    const place = JSON.stringify([groupKey, key]);
    if (seen.has(place)) {
      const within = config.groupBy ? ` where "${config.groupBy.column}" is ${quote(groupKey ?? 'null')}` : '';
      throw new Unresolvable({
        path: ['tiles', 'column'],
        message: `"${config.tiles.column}" has several rows for ${quote(key ?? 'null')}${within}, but each tile can only have one. Add up the rows in the SQL with GROUP BY.`,
      });
    }
    seen.add(place);
    const text = row[valueColumn]!;
    const value = text === null ? 0 : parseNumber(text);
    if (value === null) {
      throw new Unresolvable({
        path: ['value', 'column'],
        message: notANumber(config.value.column, text!),
      });
    }
    if (value < 0) {
      throw new Unresolvable({
        path: ['value', 'column'],
        message: `"${config.value.column}" contains ${text}, and a treemap can't show negative values. Use a bar chart instead.`,
      });
    }
    if (text === null || value === 0) {
      empty++;
      continue;
    }
    tiles++;
    let group = groups.get(groupKey);
    if (!group) {
      const name = groupKey ?? 'null';
      const shown = config.groupBy?.names?.[name] ?? name;
      // The legend tells groups apart by name, so make each one unique.
      const uses = (names.get(shown) ?? 0) + 1;
      names.set(shown, uses);
      group = {
        name: uses > 1 ? `${shown} (${uses})` : shown,
        color: config.groupBy ? (config.groupBy.colors?.[name] ?? null) : (config.color ?? null),
        total: 0,
        tiles: [],
      };
      groups.set(groupKey, group);
    }
    const name = key ?? 'null';
    group.tiles.push({ name: config.tiles.names?.[name] ?? name, value, text });
    group.total += value;
  }
  if (tiles === 0) {
    throw new Unresolvable({
      path: ['value', 'column'],
      message: `Every value in "${config.value.column}" is zero or missing, so there are no tiles to draw.`,
    });
  }
  if (tiles > maxTiles) {
    throw new Unresolvable({
      path: ['tiles', 'column'],
      message: `This makes ${tiles.toLocaleString()} tiles, which is too many to read. Combine the smallest in the SQL, to have at most ${maxTiles}.`,
    });
  }
  if (groups.size > maxSeries) {
    throw new Unresolvable({
      path: ['groupBy', 'column'],
      message: `This makes ${groups.size.toLocaleString()} groups, which is too many to tell apart. Combine the smallest in the SQL, to have at most ${maxSeries}.`,
    });
  }
  if (empty > 0) {
    warnings.push(
      `${count(empty, 'row')} with zero or nothing in "${config.value.column}" ${empty === 1 ? "isn't" : "aren't"} shown.`,
    );
  }

  const list = [...groups.values()].sort((a, b) => b.total - a.total);
  list.forEach((group) => group.tiles.sort((a, b) => b.value - a.value));
  const total = list.reduce((sum, group) => sum + group.total, 0);
  const tiny = list.flatMap((group) => group.tiles).filter((tile) => tile.value / total < tinyShare).length;
  if (tiny > 0) {
    warnings.push(
      `${count(tiny, 'tile')} may be too small to see, with less than ${(tinyShare * 100).toLocaleString()}% of the total${tiny === 1 ? '' : ' each'}.`,
    );
  }
  if (config.groupBy) {
    warnAboutGray(list, config.colors, 'group', 'groups', colorCount, warnings);
  }
  return { type: 'treemap', config, groups: list, total, warnings };
}

function resolveFunnel(config: FunnelChartConfig, data: ChartData): ResolvedFunnelChart {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const nameColumn = find(config.stages.column, ['stages', 'column']);
  const valueColumn = find(config.value.column, ['value', 'column']);
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }
  const warnings = initialWarnings(data);
  if (data.rows.length > maxSeries) {
    throw new Unresolvable({
      path: ['stages', 'column'],
      message: `This makes ${data.rows.length.toLocaleString()} stages, which is too many to follow. A funnel works best with a few steps, so combine some in the SQL.`,
    });
  }

  const seen = new Set<string | null>();
  const names = new Map<string, number>();
  const stages: Stage[] = [];
  let empty = 0;
  for (const row of data.rows) {
    const key = row[nameColumn]!;
    if (seen.has(key)) {
      throw new Unresolvable({
        path: ['stages', 'column'],
        message: `"${config.stages.column}" has several rows for ${quote(key ?? 'null')}, but each stage can only have one. Add up the rows in the SQL with GROUP BY.`,
      });
    }
    seen.add(key);
    const text = row[valueColumn]!;
    let value: number | null = null;
    if (text === null) {
      empty++;
    } else {
      value = parseNumber(text);
      if (value === null) {
        throw new Unresolvable({
          path: ['value', 'column'],
          message: notANumber(config.value.column, text),
        });
      }
      if (value < 0) {
        throw new Unresolvable({
          path: ['value', 'column'],
          message: `"${config.value.column}" contains ${text}, and a stage can't hold fewer than nothing.`,
        });
      }
    }
    const name = key ?? 'null';
    // Charting libraries tell stages apart by name, so make each one unique.
    const shown = config.stages.names?.[name] ?? name;
    const uses = (names.get(shown) ?? 0) + 1;
    names.set(shown, uses);
    stages.push({
      name: uses > 1 ? `${shown} (${uses})` : shown,
      value,
      text,
      color: config.stages.colors?.[name] ?? null,
    });
  }
  if (empty > 0) {
    warnings.push(
      `${count(empty, 'stage')} without a value in "${config.value.column}" ${empty === 1 ? 'is' : 'are'} drawn empty.`,
    );
  }
  if (config.sort && config.sort !== 'none') {
    const direction = config.sort === 'descending' ? -1 : 1;
    // Stages without a value go last, whichever way.
    stages.sort((a, b) =>
      a.value === null || b.value === null
        ? Number(a.value === null) - Number(b.value === null)
        : direction * (a.value - b.value),
    );
  }
  const largest = Math.max(0, ...stages.map((stage) => stage.value ?? 0));
  return { type: 'funnel', config, stages, largest, warnings };
}

function resolveNumber(config: NumberChartConfig, data: ChartData): ResolvedNumberChart {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const valueColumn = find(config.value.column, ['value', 'column']);
  const overColumn = config.over ? find(config.over.column, ['over', 'column']) : null;
  const compareColumn =
    config.compare?.with === 'column' && config.compare.column
      ? find(config.compare.column, ['compare', 'column'])
      : null;
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }
  const warnings = initialWarnings(data);
  // Without an over column, the first row is the value, and the rest are left out on purpose.
  const ordered =
    overColumn === null
      ? { rows: [data.rows[0]!], places: [null], times: null }
      : orderRows(config, data, overColumn, warnings);
  const latest = ordered.rows.length - 1;
  const row = ordered.rows[latest];
  if (!row) {
    throw new Unresolvable({
      path: ['over', 'column'],
      message: `No row has a value in "${config.over!.column}", so none is the latest.`,
    });
  }

  const format = config.value.format;
  const show = numberFormatter(format);
  const readValue = (text: string | null, column: string, path: Problem['path']) => {
    if (text === null) {
      return null;
    }
    const value = parseNumber(text);
    if (value === null) {
      throw new Unresolvable({ path, message: notANumber(column, text) });
    }
    return value;
  };
  const text = row[valueColumn]!;
  const value = readValue(text, config.value.column, ['value', 'column']);

  let comparison: NumberComparison | null = null;
  const { compare } = config;
  if (compare) {
    let against: string | null;
    let label: string;
    if (compare.with === 'column') {
      against = row[compareColumn!]!;
      readValue(against, compare.column!, ['compare', 'column']);
      label = compare.label ?? compare.column!;
    } else {
      const previous = ordered.rows[latest - 1];
      against = previous ? previous[valueColumn]! : null;
      readValue(against, config.value.column, ['value', 'column']);
      const { times } = ordered;
      label = compare.label ?? `the previous ${times && latest > 0 ? stepBetween(times[latest - 1]!, times[latest]!) : 'record'}`;
    }
    comparison = {
      label,
      text: against === null ? null : show(against),
      change: text === null || against === null ? null : changeBetween(text, against, config),
    };
  }
  let history: NumberHistory | null = null;
  if (config.history) {
    const first = Math.max(0, ordered.rows.length - (config.history.last ?? ordered.rows.length));
    const { times } = ordered;
    const points = ordered.rows.slice(first).map((row, i): HistoryPoint => {
      const at = first + i;
      const shown = row[valueColumn]!;
      return {
        x: times ? times[at]! : at,
        y: readValue(shown, config.value.column, ['value', 'column']),
        place: ordered.places[at]!,
        text: shown,
      };
    });
    history = { time: times !== null, points };
  }
  return {
    type: 'number',
    config,
    text: text === null ? null : show(text),
    value,
    place: ordered.places[latest] ?? null,
    comparison,
    history,
    warnings,
  };
}

/**
 * What one time is to the next, such as a month, by the calendar. Anything
 * else, such as two months apart, is a record.
 */
export function stepBetween(from: number, to: number): string {
  const [a, b] = [new Date(from), new Date(to)];
  const hour = 60 * 60 * 1000;
  if (to - from === hour) {
    return 'hour';
  }
  const midnight = (date: Date) => date.getTime() % (24 * hour) === 0;
  if (!midnight(a) || !midnight(b)) {
    return 'record';
  }
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  if (a.getUTCDate() === 1 && b.getUTCDate() === 1) {
    if (months === 12 && a.getUTCMonth() === 0) {
      return 'year';
    }
    if (months === 3 && a.getUTCMonth() % 3 === 0) {
      return 'quarter';
    }
    if (months === 1) {
      return 'month';
    }
  }
  const days = (to - from) / (24 * hour);
  return days === 1 ? 'day' : days === 7 ? 'week' : 'record';
}

/** Puts the rows in order by the over column, with the place of each, such as "Mar 2026". */
function orderRows(config: NumberChartConfig, data: ChartData, column: number, warnings: string[]) {
  const name = config.over!.column;
  const holdsTimes = timeTypes.has(data.columns[column]!.type);
  const texts = data.rows.map((row) => row[column]!);
  const placed = data.rows.filter((_, i) => texts[i] !== null);
  const missing = data.rows.length - placed.length;
  if (missing > 0) {
    warnings.push(`${count(missing, 'row')} without a value in "${name}" can't be put in order, so ${missing === 1 ? 'it’s' : 'they’re'} left out.`);
  }
  const known = placed.map((row) => row[column]!);
  const times = holdsTimes ? known.map((text) => parseTime(text)) : [];
  const numbers = !holdsTimes && numericTypes.has(data.columns[column]!.type) ? known.map((text) => parseNumber(text)) : [];
  const keys: (number | string)[] = holdsTimes && times.every((time) => time !== null)
    ? (times as number[])
    : numbers.length > 0 && numbers.every((number) => number !== null)
      ? (numbers as number[])
      : known;
  const pattern = typeof keys[0] === 'number' && holdsTimes ? timePatternFor(keys as number[]) : null;
  const placeOf = (i: number) => (pattern ? formatTime(keys[i] as number, pattern) : known[i]!);

  const seen = new Map<number | string, number>();
  keys.forEach((key, i) => {
    if (seen.has(key)) {
      throw new Unresolvable({
        path: ['over', 'column'],
        message: `"${name}" has several rows for ${quote(placeOf(i))}, but a number chart can only show one for each. Add up the rows in the SQL with GROUP BY.`,
      });
    }
    seen.set(key, i);
  });
  // Times and numbers are put in order. Text keeps the query's.
  const order = keys.map((_, i) => i);
  if (typeof keys[0] === 'number') {
    order.sort((a, b) => (keys[a] as number) - (keys[b] as number));
  }
  return {
    rows: order.map((i) => placed[i]!),
    places: order.map(placeOf),
    times: pattern ? order.map((i) => keys[i] as number) : null,
  };
}

/** The arithmetic between two numbers on the chart, and the arrow's color: up is positive, unless the config reverses it. */
function changeBetween(text: string, against: string, config: NumberChartConfig): NumberChange {
  const [value, base] = [Number(text), Number(against)];
  const format = config.value.format;
  const decimals = Math.max(decimalsOf(value), decimalsOf(base));
  const difference = Number((value - base).toFixed(Math.min(20, decimals)));
  const direction = difference > 0 ? 'up' : difference < 0 ? 'down' : 'same';
  const sign = difference > 0 ? '+' : difference < 0 ? '−' : '';
  let shown: string;
  if (format?.type === 'percent') {
    // A difference of percentages is in points, such as 2.1 pts.
    const points = Math.abs(difference) * 100;
    const places = format.decimals ?? Math.min(10, Math.max(0, decimals - 2));
    shown = `${numberFormatter({ type: 'number', decimals: places })(Number(points.toFixed(places)))} pts`;
  } else {
    shown = numberFormatter(format)(Math.abs(difference));
  }
  const percent =
    base > 0
      ? new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(Math.abs(difference) / base)
      : null;
  const good = config.compare?.good ?? 'up';
  const tone = good === 'neither' || direction === 'same' ? null : direction === good ? 'positive' : 'negative';
  return { direction, difference: sign + shown, percent, tone };
}

/** With fewer values than this, how they spread out may be chance. */
const fewValues = 20;
/** Text values past this are too many to compare as bars. */
const maxTextBars = 50;
/** Lengths and times of day, which have no axis yet. */
const durationTypes = new Set(['interval', 'time', 'timetz', 'time64']);

function resolveDistribution(config: DistributionChartConfig, data: ChartData): ResolvedDistribution {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const valueColumn = find(config.values.column, ['values', 'column']);
  const countColumn = config.counts ? find(config.counts.column, ['counts', 'column']) : null;
  if (countColumn === -1) {
    // Such as after going back to SQL that doesn't count.
    problems.at(-1)!.message += ' To count each row as one, clear the count column.';
  }
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  const { column } = config.values;
  const { type } = data.columns[valueColumn]!;
  if (timeTypes.has(type)) {
    throw new Unresolvable({
      path: ['values', 'column'],
      message: `"${column}" holds dates, which a distribution can't show yet. Count them by day or month in the SQL, and use a bar chart.`,
    });
  }
  if (durationTypes.has(type)) {
    throw new Unresolvable({
      path: ['values', 'column'],
      message: `"${column}" holds times, which a distribution can't show yet. Turn them into numbers in the SQL${type === 'time64' ? '' : `, such as minutes with extract(epoch from ${column}) / 60`}.`,
    });
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }

  const warnings = data.truncated
    ? [
        `This shows only the first ${data.rows.length.toLocaleString()} rows. The query returns more, so the shape and any percentiles may be wrong.`,
      ]
    : [];
  const countOf = (text: string | null): number => {
    const value = text === null ? null : parseNumber(text);
    if (value === null || value < 0 || !Number.isInteger(value)) {
      throw new Unresolvable({
        path: ['counts', 'column'],
        message:
          text === null
            ? `"${config.counts!.column}" has no value in one of the rows, so it can't say how many there are.`
            : `"${config.counts!.column}" contains ${quote(text)}, which isn't a count. Counts are whole numbers from zero up.`,
      });
    }
    return value;
  };
  const items: { text: string; count: number }[] = [];
  let missing = 0;
  for (const row of data.rows) {
    const text = row[valueColumn]!;
    const count = countColumn === null ? 1 : countOf(row[countColumn]!);
    if (text === null) {
      missing += count;
    } else {
      items.push({ text, count });
    }
  }
  const total = items.reduce((sum, item) => sum + item.count, 0);
  if (total === 0) {
    throw new Unresolvable({ path: ['values', 'column'], message: `"${column}" has no values to draw.` });
  }
  if (missing > 0) {
    warnings.push(`${count(missing, 'missing value')} in "${column}" ${missing === 1 ? 'is' : 'are'} left out.`);
  }
  if (total < fewValues) {
    warnings.push(`There ${total === 1 ? 'is' : 'are'} only ${count(total, 'value')}, too few to say much about how they spread out.`);
  }

  return numericTypes.has(type)
    ? { ...spreadNumbers(config, items, total), type: 'distribution', config, total, warnings }
    : { ...countTexts(config, items, total, type), type: 'distribution', config, total, warnings };
}

type Spread = Pick<ResolvedDistribution, 'bars' | 'slots' | 'ticks' | 'lines' | 'range'>;

/** One bar for each text, in the query's order or the largest first. */
function countTexts(
  config: DistributionChartConfig,
  items: { text: string; count: number }[],
  total: number,
  type: string,
): Spread {
  const { column } = config.values;
  // That's how Postgres does it. In ClickHouse it would round them.
  const how = type === 'string' ? '' : `, such as with ${column}::numeric`;
  for (const setting of ['bins', 'markers'] as const) {
    if (config[setting]) {
      throw new Unresolvable({
        path: [setting],
        message: `${setting === 'bins' ? 'Bins' : 'Lines'} only work with numbers, and "${column}" holds text. If its values are numbers, turn them into numbers in the SQL${how}.`,
      });
    }
  }
  const counts = new Map<string, number>();
  for (const { text, count } of items) {
    counts.set(text, (counts.get(text) ?? 0) + count);
  }
  if (counts.size > maxTextBars) {
    throw new Unresolvable({
      path: ['values', 'column'],
      message: `"${column}" has ${counts.size.toLocaleString()} different values, too many to compare as bars. Combine the smallest ones in the SQL, or use a table.`,
    });
  }
  const list = [...counts];
  if (config.sort === 'descending') {
    list.sort(([, a], [, b]) => b - a);
  }
  const bars = list.map(([name, count], slot) => ({ slot, name, count, share: count / total, upTo: null }));
  return { bars, slots: bars.length, ticks: null, lines: [], range: null };
}

function spreadNumbers(config: DistributionChartConfig, items: { text: string; count: number }[], total: number): Spread {
  const { column, format } = config.values;
  if (config.sort && config.sort !== 'none') {
    throw new Unresolvable({
      path: ['sort'],
      message: `Only text can be sorted by size. "${column}" holds numbers, which stay in order so that the shape shows.`,
    });
  }
  let decimals = 0;
  const values = countValues(
    items.map(({ text, count }) => {
      const value = parseNumber(text);
      if (value === null) {
        throw new Unresolvable({
          path: ['values', 'column'],
          message: notANumber(column, text, "which can't be placed among the other numbers. Leave it out in the SQL"),
        });
      }
      decimals = Math.max(decimals, decimalsOf(value));
      return { value, count };
    }),
  );
  const made = makeBars(values, config.bins);
  if (made.type === 'too-many') {
    const by = config.bins?.by === 'value';
    throw new Unresolvable({
      path: ['bins', ...(by ? ['by'] : config.bins?.by === 'width' ? ['width'] : [])],
      message: `This makes ${made.bars.toLocaleString()} bars, and more than ${maxBars} are too thin to read. ${by ? 'Use ranges instead of a bar for each value.' : 'Make the bins wider.'}`,
    });
  }

  const write = numberFormatter(fullFormat(format));
  const { bars, slots, ticks, place } =
    made.type === 'bins' ? binBars(made, format, total) : singleBars(made.values, format, total);

  // Values between two others have no end of decimals, so round them to about what the data has.
  const digits = 10 ** Math.min(Math.max(decimals, 2), 10);
  const line = (kind: DistributionLine['kind'], name: string, value: number): DistributionLine => ({
    kind,
    name,
    value: write(tidy(Math.round(value * digits) / digits)),
    at: place(value),
  });
  const { median, percentiles = [], average: mean } = config.markers ?? {};
  const lines = [
    ...(median ? [line('median', 'Median', percentile(values, 50))] : []),
    ...[...percentiles].sort((a, b) => a - b).map((percent) => line('percentile', `${percent}% ≤`, percentile(values, percent))),
    ...(mean ? [line('average', 'Average', average(values))] : []),
  ];
  return { bars, slots, ticks, lines, range: { from: write(values[0]!.value), to: write(values.at(-1)!.value) } };
}

type Placed = Pick<ResolvedDistribution, 'bars' | 'slots'> & {
  ticks: DistributionTick[];
  /** Where a value is, in slots from the left edge. */
  place: (value: number) => number;
};

/** One bar for each of some values that aren't whole numbers. */
function singleBars(values: Counted[], format: ValueFormat | undefined, total: number): Placed {
  const write = numberFormatter(fullFormat(format));
  const short = edgeFormatter(format, values.map(({ value }) => value));
  let passed = 0;
  const bars = values.map(({ value, count }, slot) => {
    passed += count;
    const middle = slot > 0 && slot < values.length - 1;
    const upTo = middle ? { share: passed / total, limit: `${write(value)} or less` } : null;
    return { slot, name: write(value), count, share: count / total, upTo };
  });
  return {
    bars,
    slots: bars.length,
    ticks: values.map(({ value }, i) => ({ text: short(value), at: i + 0.5, rank: i })),
    // Between two bars, in proportion.
    place: (value) => {
      const after = values.findIndex((item) => item.value >= value);
      if (after <= 0) {
        return after === 0 ? 0.5 : values.length - 0.5;
      }
      const [a, b] = [values[after - 1]!.value, values[after]!.value];
      return after - 0.5 + (value - a) / (b - a);
    },
  };
}

/** Bars side by side, with a gap before a tail at either end. */
function binBars(bins: Bins, format: ValueFormat | undefined, total: number): Placed {
  const { start, width, counts, under, over, whole } = bins;
  const edges = Array.from({ length: counts.length + 1 }, (_, i) => tidy(start + i * width));
  const write = edgeFormatter(fullFormat(format), edges, false);
  const short = edgeFormatter(format, edges);
  const end = edges.at(-1)!;
  const one = whole && width === 1;
  const offset = under > 0 ? 2 : 0;

  const bars: DistributionBar[] = [];
  let passed = 0;
  const add = (slot: number, name: string, count: number, limit: string | null) => {
    const before = passed;
    passed += count;
    // The first bar's own share says it already, and so does the last one's.
    const upTo = limit === null || before === 0 || passed === total ? null : { share: passed / total, limit };
    bars.push({ slot, name, count, share: count / total, upTo });
  };
  if (under > 0) {
    add(0, `Under ${write(start)}`, under, null);
  }
  counts.forEach((count, i) => {
    const [from, to] = [edges[i]!, edges[i + 1]!];
    const name = one ? write(from) : whole ? `${write(from)} to ${write(to - 1)}` : `${write(from)} to under ${write(to)}`;
    add(offset + i, name, count, one ? `${write(from)} or less` : whole ? `${write(to - 1)} or less` : `under ${write(to)}`);
  });
  if (over > 0) {
    const share = passed / total;
    add(offset + counts.length + 1, `${write(end)} or more`, over, null);
    bars.at(-1)!.upTo = passed > over ? { share, limit: `under ${write(end)}` } : null;
  }

  const ticks: DistributionTick[] = one
    ? counts.map((_, i) => ({ text: short(edges[i]!), at: offset + i + 0.5, rank: Math.round(edges[i]!) }))
    : edges
        // A tail's label has the number at its edge already.
        .map((edge, i) => ({ text: short(edge), at: offset + i, rank: Math.round(edge / width) }))
        .filter((_, i) => !(i === 0 && under > 0) && !(i === counts.length && over > 0));
  if (under > 0) {
    ticks.unshift({ text: `<${short(start)}`, at: 0.5, rank: null });
  }
  const slots = offset + counts.length + (over > 0 ? 2 : 0);
  if (over > 0) {
    ticks.push({ text: `${short(end)}+`, at: slots - 0.5, rank: null });
  }
  return {
    bars,
    slots,
    ticks,
    place: (value) => {
      if (value < start) {
        return 0.5;
      }
      // Past the last bin, but not in a tail, only happens between the two.
      if (value >= end) {
        return over > 0 ? slots - 0.5 : slots;
      }
      // A whole number stands for the middle of its place in the bar.
      return offset + (value - start + (whole ? 0.5 : 0)) / width;
    },
  };
}

/** The format with nothing shortened. */
function fullFormat(format: ValueFormat | undefined): ValueFormat | undefined {
  return format && 'compact' in format ? { ...format, compact: false } : format;
}

function decimalsNeeded(format: ValueFormat, numbers: number[]): number {
  const most = Math.max(0, ...numbers.map(decimalsOf));
  return Math.min(10, format.type === 'percent' ? Math.max(0, most - 2) : most);
}

/** Writes the edges of bins as short as they can be without changing any: $20 and not $20.00, and 20K if asked to shorten. */
function edgeFormatter(
  format: ValueFormat | undefined,
  numbers: number[],
  shorten = true,
): (value: number | string) => string {
  if (format && 'compact' in format && format.compact) {
    return numberFormatter(format);
  }
  const chosen: ValueFormat = format ?? { type: 'number' };
  const large = Math.max(...numbers.map(Math.abs)) >= 10_000;
  if (shorten && large && chosen.type !== 'percent' && numbers.every(staysExact)) {
    return numberFormatter({ ...chosen, decimals: undefined, compact: true });
  }
  const needed = decimalsNeeded(chosen, numbers);
  // 50 cents is $0.50, not $0.5.
  const decimals = chosen.type === 'currency' && needed > 0 ? Math.max(needed, 2) : needed;
  return numberFormatter({ ...chosen, decimals });
}

/** Whether a number is still itself when it's shortened, as 1.5M is and 1.25M, which becomes 1.3M, isn't. */
function staysExact(value: number): boolean {
  const size = Math.abs(value);
  if (size < 1000) {
    return Number.isInteger(value);
  }
  const unit = 1000 ** Math.floor(tidy(Math.log10(size) / 3));
  const short = tidy(size / unit);
  return Number.isInteger(short) || (short < 10 && decimalsOf(short) === 1);
}

/** Names that control usually has, the likeliest first. */
const controlNames = ['control', 'baseline', 'original', 'a'];
/** Control, and as many variants as there are colors. */
const maxGroups = 9;

/** Which group to compare with, when the config doesn't say: one that's named like it, or else the first. */
export function likelyControl(keys: string[]): string | undefined {
  const plain = keys.map((key) => key.trim().toLowerCase());
  const named = controlNames.map((name) => plain.indexOf(name)).find((i) => i >= 0);
  return keys[named ?? 0];
}

function resolveAbTest(config: AbTestChartConfig, data: ChartData): ResolvedAbTest {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const groupColumn = find(config.groups.column, ['groups', 'column']);
  const stepColumns = config.steps.map(({ column }, i) => find(column, ['steps', i, 'column']));
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }

  const steps = config.steps.map(({ column, label }) => label ?? column);
  const everyone = config.steps[0]!.column;
  const found = new Map<string, number[]>();
  for (const row of data.rows) {
    const key = row[groupColumn] ?? 'null';
    if (found.has(key)) {
      throw new Unresolvable({
        path: ['groups', 'column'],
        message: `"${config.groups.column}" has several rows for ${quote(key)}, but each group can only have one. Add up the rows in the SQL with GROUP BY.`,
      });
    }
    const counts = stepColumns.map((column, i) => {
      const text = row[column] ?? null;
      const value = text === null ? null : parseNumber(text);
      if (value === null || value < 0 || !Number.isInteger(value)) {
        throw new Unresolvable({
          path: ['steps', i, 'column'],
          message: `"${config.steps[i]!.column}" ${text === null ? 'is empty' : `is ${quote(text)}`} for ${quote(key)}, but it must be a number of people.`,
        });
      }
      return value;
    });
    const over = counts.findIndex((value) => value > counts[0]!);
    if (over > 0) {
      const { column } = config.steps[over]!;
      throw new Unresolvable({
        path: ['steps', over, 'column'],
        message: `"${column}" has ${counts[over]!.toLocaleString()} for ${quote(key)}, more than the ${counts[0]!.toLocaleString()} in "${everyone}", which should be everyone in the group. Count each person once, with count(DISTINCT …), and check that the first step is everyone.`,
      });
    }
    found.set(key, counts);
  }

  const keys = [...found.keys()];
  if (keys.length < 2) {
    throw new Unresolvable({
      path: ['groups', 'column'],
      message: `The result only has one group, ${quote(keys[0]!)}. A test needs at least two to compare.`,
    });
  }
  if (keys.length > maxGroups) {
    throw new Unresolvable({
      path: ['groups', 'column'],
      message: `This makes ${keys.length.toLocaleString()} groups, but a test can have at most ${maxGroups}. Check that "${config.groups.column}" is the column that names them.`,
    });
  }
  const control = config.groups.control ?? likelyControl(keys)!;
  if (!found.has(control)) {
    throw new Unresolvable({
      path: ['groups', 'control'],
      message: `The result has no group named ${quote(control)}. It has: ${keys.join(', ')}.`,
    });
  }

  const goal = config.goal === undefined ? steps.length - 1 : config.steps.findIndex(({ column }) => column === config.goal);
  const { show = 'different', margin = 0, confidence = 95, detect, power = 80, correct = true } = config.test ?? {};
  const test: Test = {
    question: show,
    margin: margin / 100,
    confidence: confidence / 100,
    comparisons: correct ? keys.length - 1 : 1,
    power: power / 100,
    detect: detect === undefined ? null : detect / 100,
  };
  const sampleOf = (key: string): Sample => ({ users: found.get(key)![0]!, converted: found.get(key)![goal]! });
  const groups = [control, ...keys.filter((key) => key !== control)].map((key): AbTestGroup => {
    const counts = found.get(key)!;
    const [everyone] = counts as [number];
    const [variant, base] = [sampleOf(key), sampleOf(control)];
    return {
      name: config.groups.names?.[key] ?? key,
      color: config.groups.colors?.[key] ?? null,
      counts,
      shares: counts.map((value) => (everyone === 0 ? null : value / everyone)),
      result: key === control ? null : canCompare(variant, base) ? compare(variant, base, test) : 'too-few',
    };
  });
  return { type: 'ab-test', config, steps, goal, groups, test, decimals: rateDecimals(groups, goal), warnings: initialWarnings(data) };
}

/**
 * One digit after the decimal point, or more when that would write a small rate
 * as 0%, a large one as 100%, or two that differ significantly as the same.
 */
function rateDecimals(groups: AbTestGroup[], goal: number): number {
  const rates = groups.map(({ shares }) => shares[goal] ?? 0);
  const write = (rate: number, decimals: number) => (rate * 100).toFixed(decimals);
  const isClear = (decimals: number) =>
    rates.every(
      (rate, i) =>
        (rate === 0 || Number(write(rate, decimals)) > 0) &&
        (rate === 1 || Number(write(rate, decimals)) < 100) &&
        (outcomeOf(groups[i]!) !== 'shown' || rate === rates[0] || write(rate, decimals) !== write(rates[0]!, decimals)),
    );
  return [1, 2, 3].find(isClear) ?? 4;
}

const outcomeOf = ({ result }: AbTestGroup) => (result === null || result === 'too-few' ? null : result.outcome);

function resolveTable(config: TableChartConfig, data: ChartData): ResolvedTable {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const items: TableColumnConfig[] = config.columns ?? data.columns.map((column) => ({ column: column.name }));
  const sources = items.map((item, i) => find(item.column, ['columns', i, 'column']));
  const rules = (config.colorRules ?? []).map((rule, i) => ({
    rule,
    i,
    source: find(rule.column, ['colorRules', i, 'column']),
  }));
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  const typeOf = (source: number) => data.columns[source]!.type;
  for (const { rule, i, source } of rules) {
    if (isNumberTest(rule) && !numericTypes.has(typeOf(source))) {
      problems.push({
        path: ['colorRules', i, 'test'],
        message: `Rule ${i + 1} compares numbers, but "${rule.column}" isn't a number column. Use a text test such as "is" or "contains".`,
      });
    }
  }
  items.forEach((item, i) => {
    const source = sources[i]!;
    const numeric = numericTypes.has(typeOf(source));
    if (item.shade && !numeric) {
      problems.push({
        path: ['columns', i, 'shade'],
        message: `"${item.column}" isn't a number column, so it can't be shaded.`,
      });
    }
    if (item.format?.type === 'date' && !timeTypes.has(typeOf(source))) {
      problems.push({
        path: ['columns', i, 'format'],
        message: `"${item.column}" isn't a date column, so it can't have a date format.`,
      });
    }
  });
  let sort: ResolvedTable['sort'] = null;
  if (config.sort) {
    const column = items.findIndex((item) => item.column === config.sort!.column);
    if (column < 0) {
      problems.push({
        path: ['sort', 'column'],
        message: `The table doesn't show "${config.sort.column}". Sort by one of: ${items.map((item) => item.column).join(', ')}.`,
      });
    }
    sort = { column, direction: config.sort.direction ?? 'ascending' };
  }
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }

  const columns: TableColumn[] = items.map((item, i) => ({
    name: item.column,
    heading: item.heading ?? item.column,
    align: item.align ?? (numericTypes.has(typeOf(sources[i]!)) ? 'right' : 'left'),
    width: item.width ?? null,
    shade: item.shade ? { color: item.shade.color ?? null } : null,
  }));
  const writers = items.map((item, i) => {
    const source = sources[i]!;
    const { format } = item;
    const time = timeTypes.has(typeOf(source));
    const numeric = numericTypes.has(typeOf(source));
    return (text: string): { text: string; key: number | string } => {
      if (time) {
        const value = parseTime(text);
        return {
          text: value !== null && format?.type === 'date' ? formatTime(value, format.pattern) : text,
          key: value ?? text,
        };
      }
      if (numeric) {
        const value = parseNumber(text);
        if (value === null) {
          return { text, key: text };
        }
        return { text: format && format.type !== 'date' ? numberFormatter(format)(text) : text, key: value };
      }
      if (format) {
        throw new Unresolvable({
          path: ['columns', i, 'format'],
          message: `"${item.column}" isn't a number or date column, so it can't have a format.`,
        });
      }
      return { text, key: text };
    };
  });

  const rows = data.rows.map((row) => {
    const passing = rules.filter(({ rule, source }) => passes(rule, row[source]!));
    return items.map((_, i): TableCell => {
      const raw = row[sources[i]!]!;
      const written = raw === null ? { text: null, key: null } : writers[i]!(raw);
      const rule = passing.find(({ rule, source }) => rule.scope === 'row' || source === sources[i])?.rule;
      return { ...written, background: rule?.background ?? null, color: rule?.textColor ?? null, shade: null };
    });
  });

  // Shades depend on every value in the column. Empty cells and cells a rule colors have none.
  const shadeKeys: ShadeKey[] = [];
  items.forEach((item, i) => {
    if (!item.shade) {
      return;
    }
    const values = rows.map((row) => row[i]!.key).filter((key): key is number => typeof key === 'number');
    const shadeOf = shader(item.shade, values);
    for (const row of rows) {
      const cell = row[i]!;
      if (typeof cell.key === 'number' && cell.background === null) {
        Object.assign(cell, shadeOf(cell.key));
      }
    }
    const key = shadeKey(item.shade, (middle) => writers[i]!(String(middle)).text);
    if (key) {
      shadeKeys.push({ ...key, column: columns[i]!.heading });
    }
  });

  const totals = data.totals
    ? sources.map((source, i) => {
        const raw = data.totals![source] ?? null;
        return raw === null ? null : writers[i]!(raw).text;
      })
    : null;

  return { type: 'table', config, columns, rows, totals, sort, shadeKeys, warnings: initialWarnings(data) };
}

/**
 * How to shade each value. With one color, the smallest is lightest and the
 * largest darkest. With two, both sides of the middle use the same steps, so
 * values equally far from it are equally strong, and the middle has none.
 */
function shader(settings: ShadeConfig, values: number[]): (value: number) => Pick<MatrixCell, 'shade' | 'shadeColor'> {
  if (settings.scale === 'positive-negative') {
    const middle = settings.middle ?? 0;
    const furthest = Math.max(...values.map((value) => Math.abs(value - middle)));
    const { above, below } = sides(settings);
    return (value) =>
      value === middle
        ? { shade: null }
        : { shade: Math.abs(value - middle) / furthest, shadeColor: value > middle ? above : below };
  }
  const low = Math.min(...values);
  const high = Math.max(...values);
  return (value) => ({ shade: high === low ? 1 : (value - low) / (high - low) });
}

const sides = (settings: ShadeConfig): { above: ShadeColor; below: ShadeColor } =>
  settings.better === 'lower'
    ? { above: 'negative', below: 'positive' }
    : { above: 'positive', below: 'negative' };

/** With a middle of 0, each value's sign already says which side it's on. */
function shadeKey(settings: ShadeConfig | undefined, write: (middle: number) => string): ShadeKey | null {
  return settings?.scale === 'positive-negative' && settings.middle
    ? { middle: write(settings.middle), ...sides(settings) }
    : null;
}

/** The rows that fall in one cell of a matrix. */
interface Bucket {
  values: number[];
  /** The value as the database printed it, for a cell of one row. */
  text: string | null;
  rows: number;
  /** Values that aren't null, which is what count counts. */
  present: number;
}

function resolveMatrix(config: MatrixChartConfig, data: ChartData): ResolvedMatrix {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const rowColumn = find(config.rows.column, ['rows', 'column']);
  const columnColumn = find(config.columns.column, ['columns', 'column']);
  const valueColumn = find(config.value.column, ['value', 'column']);
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }
  const summary = config.summary ?? 'none';

  // Places in the query's order. A Map keeps null apart from the text "null".
  const rowKeys = new Map<string | null, number>();
  const columnKeys = new Map<string | null, number>();
  const buckets = new Map<string, Bucket>();
  for (const row of data.rows) {
    const r = row[rowColumn]!;
    const c = row[columnColumn]!;
    if (!rowKeys.has(r)) {
      rowKeys.set(r, rowKeys.size);
    }
    if (!columnKeys.has(c)) {
      columnKeys.set(c, columnKeys.size);
    }
    const id = `${rowKeys.get(r)},${columnKeys.get(c)}`;
    const bucket = buckets.get(id) ?? { values: [], text: null, rows: 0, present: 0 };
    buckets.set(id, bucket);
    bucket.rows++;
    if (summary === 'none' && bucket.rows > 1) {
      throw new Unresolvable({
        path: ['summary'],
        message: `Several rows fall where "${config.rows.column}" is ${quote(r ?? 'null')} and "${config.columns.column}" is ${quote(c ?? 'null')}. Add them up in the SQL with GROUP BY, or choose a summary to combine them.`,
      });
    }
    const text = row[valueColumn]!;
    if (text === null) {
      continue;
    }
    bucket.present++;
    bucket.text = text;
    if (summary !== 'count') {
      const value = parseNumber(text);
      if (value === null) {
        throw new Unresolvable({
          path: ['value', 'column'],
          message: notANumber(config.value.column, text),
        });
      }
      bucket.values.push(value);
    }
  }
  for (const [axis, count, limit] of [
    ['rows', rowKeys.size, maxMatrixRows],
    ['columns', columnKeys.size, maxMatrixColumns],
  ] as const) {
    if (count > limit) {
      throw new Unresolvable({
        path: [axis, 'column'],
        message: `"${config[axis].column}" has ${count.toLocaleString()} values, which is too many ${axis} to read (at most ${limit}). Show fewer in the SQL, or swap the rows and columns.`,
      });
    }
  }

  const write = summary === 'count' ? numberFormatter() : numberFormatter(config.value.format);
  const empty = (): MatrixCell => ({ text: null, value: null, shade: null });
  // Combines the rows in some cells with the chosen summary. Totals combine the rows themselves, not the cells.
  const combine = (parts: Bucket[]): MatrixCell => {
    if (parts.length === 0) {
      return empty();
    }
    if (summary === 'none') {
      const [only] = parts;
      return only!.text === null ? empty() : { text: write(only!.text), value: only!.values[0] ?? null, shade: null };
    }
    if (summary === 'count') {
      const value = parts.reduce((sum, part) => sum + part.present, 0);
      return { text: write(value), value, shade: null };
    }
    const values = parts.flatMap((part) => part.values);
    if (values.length === 0) {
      return empty();
    }
    const sum = () => values.reduce((total, item) => total + item, 0);
    const value =
      summary === 'sum'
        ? sum()
        : summary === 'average'
          ? sum() / values.length
          : summary === 'min'
            ? Math.min(...values)
            : Math.max(...values);
    return { text: write(value), value, shade: null };
  };

  const rowList = [...rowKeys.keys()];
  const columnList = [...columnKeys.keys()];
  const byRow = rowList.map((): Bucket[] => []);
  const byColumn = columnList.map((): Bucket[] => []);
  for (const [id, bucket] of buckets) {
    const [r, c] = id.split(',').map(Number) as [number, number];
    byRow[r]!.push(bucket);
    byColumn[c]!.push(bucket);
  }
  const combined = summary !== 'none';
  const rowTotals = combined ? byRow.map(combine) : [];
  const columnTotals = combined ? byColumn.map(combine) : [];

  const order = (keys: (string | null)[], totals: MatrixCell[], sort: 'none' | 'name' | 'total' | undefined) => {
    const places = keys.map((_, i) => i);
    if (sort === 'name') {
      places.sort((a, b) => {
        const [x, y] = [keys[a]!, keys[b]!];
        return x === null || y === null
          ? Number(x === null) - Number(y === null)
          : x.localeCompare(y, undefined, { numeric: true });
      });
    } else if (sort === 'total') {
      places.sort((a, b) => (totals[b]!.value ?? -Infinity) - (totals[a]!.value ?? -Infinity));
    }
    return places;
  };
  const rowOrder = order(rowList, rowTotals, config.rows.sort);
  const columnOrder = order(columnList, columnTotals, config.columns.sort);
  const cells = rowOrder.map((r) =>
    columnOrder.map((c) => {
      const bucket = buckets.get(`${r},${c}`);
      return combine(bucket ? [bucket] : []);
    }),
  );

  if (config.shading?.show !== false) {
    const values = cells.flat().flatMap((cell) => (cell.value === null ? [] : [cell.value]));
    const shadeOf = shader(config.shading ?? {}, values);
    for (const cell of cells.flat()) {
      if (cell.value !== null) {
        Object.assign(cell, shadeOf(cell.value));
      }
    }
  }

  const valueName = config.value.label ?? config.value.column;
  return {
    type: 'matrix',
    config,
    valueHeading: summary === 'none' ? valueName : `${summaryNames[summary]} of ${valueName}`,
    rowHeading: config.rows.label ?? config.rows.column,
    columnHeading: config.columns.label ?? config.columns.column,
    rows: rowOrder.map((r) => rowList[r]!),
    columns: columnOrder.map((c) => columnList[c]!),
    cells,
    totals:
      combined && config.totals
        ? {
            label: summaryNames[summary],
            rows: rowOrder.map((r) => rowTotals[r]!),
            columns: columnOrder.map((c) => columnTotals[c]!),
            all: combine([...buckets.values()]),
          }
        : null,
    shadeKey: config.shading?.show === false ? null : shadeKey(config.shading, write),
    warnings: initialWarnings(data),
  };
}

function isNumberTest(rule: ColorRuleConfig): boolean {
  return (numberTests as readonly string[]).includes(rule.test);
}

/** Whether a value passes a color rule's test. */
export function passes(rule: ColorRuleConfig, text: string | null): boolean {
  switch (rule.test) {
    case 'is-empty':
      return text === null || text === '';
    case 'is-not-empty':
      return text !== null && text !== '';
    case 'is':
      return text === rule.value;
    case 'is-not':
      return text !== rule.value;
    case 'contains':
      return text !== null && text.toLocaleLowerCase().includes((rule.value ?? '').toLocaleLowerCase());
  }
  const value = text === null ? null : parseNumber(text);
  const target = rule.number;
  if (value === null || target === undefined) {
    return false;
  }
  switch (rule.test) {
    case 'equals':
      return value === target;
    case 'not-equals':
      return value !== target;
    case 'greater-than':
      return value > target;
    case 'at-least':
      return value >= target;
    case 'less-than':
      return value < target;
    case 'at-most':
      return value <= target;
    case 'between':
      return rule.to !== undefined && value >= target && value <= rule.to;
  }
}

/** Sorts a table's rows for the view: empty cells last, whichever way. */
export function sortRows(rows: TableCell[][], column: number, direction: 'ascending' | 'descending'): TableCell[][] {
  const sign = direction === 'ascending' ? 1 : -1;
  const compare = (a: TableCell['key'], b: TableCell['key']) => {
    if (a === null || b === null) {
      return Number(a === null) - Number(b === null);
    }
    if (typeof a === 'number' && typeof b === 'number') {
      return sign * (a - b);
    }
    return sign * String(a).localeCompare(String(b), undefined, { numeric: true });
  };
  return [...rows].sort((x, y) => compare(x[column]!.key, y[column]!.key));
}

/** A stage's share of the first stage, and of the stage before. Null where there's nothing to divide by. */
export function stageShares(
  chart: ResolvedFunnelChart,
  index: number,
): { first: number | null; previous: number | null } {
  const value = chart.stages[index]?.value ?? null;
  const share = (base: number | null | undefined) => (value === null || !base ? null : value / base);
  return { first: share(chart.stages[0]?.value), previous: index === 0 ? null : share(chart.stages[index - 1]?.value) };
}

function resolveScatter(config: ScatterChartConfig, data: ChartData, colorCount: number): ResolvedScatterChart {
  const problems: Problem[] = [];
  const find = columnFinder(data, problems);
  const xColumn = find(config.x.column, ['x', 'column']);
  const yColumn = find(config.y.column, ['y', 'column']);
  const sizeColumn = config.size ? find(config.size.column, ['size', 'column']) : null;
  const groupColumn = config.colorBy ? find(config.colorBy.column, ['colorBy', 'column']) : null;
  const nameColumn = config.pointName ? find(config.pointName, ['pointName']) : null;
  if (problems.length > 0) {
    throw new Unresolvable(...problems);
  }
  if (data.rows.length === 0) {
    throw new Unresolvable({ path: [], message: 'There are no rows to draw.' });
  }
  const warnings = initialWarnings(data);
  const xTime = timeTypes.has(data.columns[xColumn]!.type);

  const read = (text: string, axis: 'x' | 'y', time: boolean): number => {
    const { column, scale } = config[axis];
    const value = time ? parseTime(text) : parseNumber(text);
    if (value === null) {
      throw new Unresolvable({
        path: [axis, 'column'],
        message: time ? `"${column}" contains ${quote(text)}, which isn't a date.` : notANumber(column, text),
      });
    }
    if (scale === 'log' && value <= 0) {
      throw new Unresolvable({
        path: [axis, 'column'],
        message: `"${column}" contains ${text}, and a log scale can't show zero or negative values.`,
      });
    }
    return value;
  };

  const groups = new Map<string, ScatterGroup>();
  let unplaced = 0;
  let unsized = 0;
  let largestSize: number | null = null;
  for (const row of data.rows) {
    const xText = row[xColumn]!;
    const yText = row[yColumn]!;
    if (xText === null || yText === null) {
      unplaced++;
      continue;
    }
    const x = read(xText, 'x', xTime);
    const y = read(yText, 'y', false);
    let size: number | null = null;
    const sizeText = sizeColumn === null ? null : row[sizeColumn]!;
    if (sizeColumn !== null) {
      if (sizeText === null) {
        unsized++;
      } else {
        size = parseNumber(sizeText);
        if (size === null) {
          throw new Unresolvable({
            path: ['size', 'column'],
            message: notANumber(config.size!.column, sizeText),
          });
        }
        if (size < 0) {
          throw new Unresolvable({
            path: ['size', 'column'],
            message: `"${config.size!.column}" contains ${sizeText}, and a point can't be smaller than nothing.`,
          });
        }
        largestSize = Math.max(largestSize ?? 0, size);
      }
    }
    const key = groupColumn === null ? '' : (row[groupColumn] ?? 'null');
    let group = groups.get(key);
    if (!group) {
      if (groups.size === maxSeries) {
        throw new Unresolvable({
          path: ['colorBy', 'column'],
          message: `"${config.colorBy!.column}" has more than ${maxSeries} values, which is too many colors to tell apart. Color by a column with fewer values.`,
        });
      }
      group = {
        name: groupColumn === null ? (config.y.label ?? config.y.column) : (config.colorBy!.names?.[key] ?? key),
        color: groupColumn === null ? (config.color ?? null) : (config.colorBy!.colors?.[key] ?? null),
        points: [],
      };
      groups.set(key, group);
    }
    const name = nameColumn === null ? null : row[nameColumn]!;
    group.points.push({ x, y, size, xText, yText, sizeText, name });
  }
  if (groups.size === 0) {
    throw new Unresolvable({
      path: ['y', 'column'],
      message: `Every row is missing "${config.x.column}" or "${config.y.column}", so there are no points to draw.`,
    });
  }
  if (unplaced > 0) {
    warnings.push(
      `${count(unplaced, 'row')} without "${config.x.column}" or "${config.y.column}" ${unplaced === 1 ? "isn't" : "aren't"} shown.`,
    );
  }
  if (unsized > 0) {
    warnings.push(
      `${count(unsized, 'point')} without "${config.size!.column}" ${unsized === 1 ? 'is' : 'are'} drawn at the smallest size.`,
    );
  }
  const list = [...groups.values()];
  warnAboutGray(list, config.colors, 'group', 'groups', colorCount, warnings);

  const format = config.x.format;
  let xLabel: (value: number) => string;
  if (xTime) {
    const pattern =
      format?.type === 'date' ? format.pattern : timePatternFor(list.flatMap((group) => group.points.map((p) => p.x)));
    xLabel = (value) => formatTime(value, pattern);
  } else {
    const write = numberFormatter(format?.type === 'date' ? undefined : format);
    xLabel = (value) => write(value);
  }
  return { type: 'scatter', config, xTime, xLabel, groups: list, largestSize, warnings };
}

const quote = (text: string) => `"${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
