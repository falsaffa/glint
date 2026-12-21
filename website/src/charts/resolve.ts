import type {
  ChartConfig,
  FunnelChartConfig,
  PieChartConfig,
  ScatterChartConfig,
  SeriesChartConfig,
  SeriesConfig,
  YAxisConfig,
} from './config';
import { formatTime, numberFormatter, parseNumber, parseTime, timePatternFor } from './format';
import type { Checked, Problem } from './validate';

/** The shape that queries return. */
export interface ChartData {
  /** Types are Postgres's own, such as "int8". */
  columns: { name: string; type: string }[];
  /** Values as Postgres prints them. Null means NULL. */
  rows: (string | null)[][];
  /** Whether the query result was cut off at a limit. */
  truncated?: boolean;
}

/** A chart with its data in place, independent of any charting library. */
export type ResolvedChart = ResolvedSeriesChart | ResolvedPieChart | ResolvedScatterChart | ResolvedFunnelChart;

export interface ResolvedSeriesChart {
  type: 'series';
  config: SeriesChartConfig;
  x: ResolvedX;
  axes: YAxisConfig[];
  series: ResolvedSeries[];
  warnings: string[];
}

export type ResolvedX =
  { type: 'category'; labels: string[] } | { type: 'time' | 'number'; label: (value: number) => string };

export interface ResolvedSeries {
  name: string;
  config: SeriesConfig;
  /** An index into the chart's axes. */
  axis: number;
  /** A color from the config, if it has one for this series. */
  color: string | null;
  points: Point[];
}

export interface Point {
  /** For categories, an index into the labels. */
  x: number;
  /** Null where the value is missing. */
  y: number | null;
  /** The value as Postgres printed it. */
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
  /** The value as Postgres printed it. */
  text: string;
  /** A color from the config, if it has one for this slice. */
  color: string | null;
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
  /** The value as Postgres printed it. */
  text: string | null;
  /** A color from the config, if it has one for this stage. */
  color: string | null;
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
  /** The values as Postgres printed them. */
  xText: string;
  yText: string;
  sizeText: string | null;
  /** From the point name column, if there is one. */
  name: string | null;
}

export const maxSeries = 50;
/** How many series get their own color by default. */
export const paletteSize = 8;
/** Postgres types that hold dates, and those that hold numbers. */
export const timeTypes = new Set(['date', 'timestamp', 'timestamptz']);
export const numericTypes = new Set(['int2', 'int4', 'int8', 'float4', 'float8', 'numeric']);

/** Collects problems, so that someone sees all of them at once. */
class Unresolvable extends Error {
  problems: Problem[];
  constructor(...problems: Problem[]) {
    super(problems[0]?.message);
    this.problems = problems;
  }
}

/** Step 2: matches a config to the data. It never sums, drops, or fills in rows silently. */
export function resolveChart(config: ChartConfig, data: ChartData): Checked<ResolvedChart> {
  try {
    switch (config.type) {
      case 'series':
        return { ok: true, value: resolve(config, data) };
      case 'pie':
        return { ok: true, value: resolvePie(config, data) };
      case 'scatter':
        return { ok: true, value: resolveScatter(config, data) };
      case 'funnel':
        return { ok: true, value: resolveFunnel(config, data) };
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

function resolve(config: SeriesChartConfig, data: ChartData): ResolvedSeriesChart {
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
        config: item,
        axis,
        color: (split === null ? item.color : item.splitBy?.colors?.[key]) ?? null,
        points: rows.map((row) => readPoint(data.rows[row]![y]!, positions[row]!, i, item.column, axes[axis]!)),
      });
    }
  });

  warnAboutGray(series, config.colors, 'series', 'series', warnings);
  series.forEach((item) => checkRepeats(item, x, config, warnings));
  return { type: 'series', config, x, axes, series, warnings };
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
    const x: ResolvedX = { type: 'category', labels: categories.map(label) };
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
      message: `"${column}" contains ${quote(text)}, which isn't a number.`,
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

function initialWarnings(data: ChartData): string[] {
  return data.truncated ? ['The query result was cut off at a limit, so this chart is incomplete.'] : [];
}

/** Things beyond the palette are gray, unless the config gives them colors. */
function warnAboutGray(items: { color: string | null }[], colors: string[] | undefined, one: string, many: string, warnings: string[]) {
  const plain = items.filter((item, i) => i >= paletteSize && !item.color && !colors?.[i]).length;
  if (plain > 0) {
    warnings.push(
      `${count(plain, one, many)} beyond the first ${paletteSize} ${plain === 1 ? 'is' : 'are'} gray, because more colors would be hard to tell apart. Set "colors" to choose your own.`,
    );
  }
}

function resolvePie(config: PieChartConfig, data: ChartData): ResolvedPieChart {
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
      throw new Unresolvable({ path: ['value', 'column'], message: `"${config.value.column}" contains ${quote(text)}, which isn't a number.` });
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
  warnAboutGray(slices, config.colors, 'slice', 'slices', warnings);
  return { type: 'pie', config, slices, total, warnings };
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
          message: `"${config.value.column}" contains ${quote(text)}, which isn't a number.`,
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

/** A stage's share of the first stage, and of the stage before. Null where there's nothing to divide by. */
export function stageShares(
  chart: ResolvedFunnelChart,
  index: number,
): { first: number | null; previous: number | null } {
  const value = chart.stages[index]?.value ?? null;
  const share = (base: number | null | undefined) => (value === null || !base ? null : value / base);
  return { first: share(chart.stages[0]?.value), previous: index === 0 ? null : share(chart.stages[index - 1]?.value) };
}

function resolveScatter(config: ScatterChartConfig, data: ChartData): ResolvedScatterChart {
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
        message: `"${column}" contains ${quote(text)}, which isn't ${time ? 'a date' : 'a number'}.`,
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
            message: `"${config.size!.column}" contains ${quote(sizeText)}, which isn't a number.`,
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
  warnAboutGray(list, config.colors, 'group', 'groups', warnings);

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
