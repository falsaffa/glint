import {
  canDetect,
  needsMargin,
  type AbTestChartConfig,
  type HighlightConfig,
  type ChartConfig,
  type ChartType,
  type DistributionChartConfig,
  type FunnelChartConfig,
  type MatrixChartConfig,
  type NumberChartConfig,
  type PieChartConfig,
  type TableChartConfig,
  type TableColumnConfig,
  type ScatterChartConfig,
  type TreemapChartConfig,
  type ShadeConfig,
  type SeriesChartConfig,
  type SeriesConfig,
  type ValueFormat,
  type YAxisConfig,
} from '../config';
import type { Path } from '../jsonSchema';
import { parseNumber, parseTime } from '../format';
import { numericTypes, timeTypes, type ChartData } from '../resolve';

/*
 * Changes to a config made by the form. Each returns a new config and keeps
 * everything it doesn't touch, including settings the form doesn't show.
 *
 * A result can be invalid for a while, such as when a required number is being
 * retyped. Validation reports that, and the form shows it at the field.
 */

type Container = Record<string | number, unknown>;

export function getAt(value: unknown, path: Path): unknown {
  return path.reduce<unknown>((current, part) => (current as Container | undefined)?.[part], value);
}

/** Sets a value, or removes it if it's undefined, along with any object that this leaves empty. */
function setAt(container: unknown, [part, ...rest]: Path, value: unknown): unknown {
  const copy = (
    Array.isArray(container) ? [...(container as unknown[])] : typeof part === 'number' ? [] : { ...(container as object) }
  ) as Container;
  const next = rest.length > 0 ? setAt(copy[part!], rest, value) : value;
  const isEmpty = next === undefined || (typeof next === 'object' && next !== null && Object.keys(next).length === 0);
  if (isEmpty && !Array.isArray(copy)) {
    delete copy[part!];
  } else {
    copy[part!] = next;
  }
  return copy;
}

export function setValue<T extends ChartConfig>(config: T, path: Path, value: unknown): T {
  let next = setAt(config, path, value) as ChartConfig;
  const [top, index, field, subfield] = path;

  if (top === 'series' && typeof index === 'number' && next.type === 'series') {
    const edit = (change: (series: SeriesConfig) => void) => {
      const chart = next as SeriesChartConfig;
      const series = { ...chart.series[index]! };
      change(series);
      next = { ...chart, series: chart.series.with(index, series) };
    };
    if (field === 'type') {
      edit((series) => delete series[value === 'bar' ? 'line' : 'bar']);
    }
    if (field === 'splitBy' && subfield === 'column') {
      // Names and colors belong to the old column's values, and one color can't cover several series.
      edit((series) => {
        delete series.color;
        if (typeof value === 'string') {
          series.splitBy = { column: value };
        } else {
          delete series.splitBy;
        }
      });
      if (next.type === 'series') {
        // One set of lines stays, for the first of the new groups.
        let kept = false;
        next = moveAnalysis(next, (lines) => {
          if (lines.series !== index) {
            return lines;
          }
          const first = !kept;
          kept = true;
          const next = { ...lines };
          delete next.group;
          return first ? next : null;
        });
      }
    }
  }
  if (top === 'groupBy' && index === 'column' && next.type === 'treemap') {
    // Names and colors belong to the old column's values. A legend and several
    // colors only work with groups, and one color only without them.
    const treemap: TreemapChartConfig = { ...next };
    if (typeof value === 'string') {
      treemap.groupBy = { column: value };
      delete treemap.color;
    } else {
      delete treemap.groupBy;
      delete treemap.colors;
      delete treemap.legend;
    }
    next = treemap;
  }
  if (top === 'columns' && typeof index === 'number' && field === 'shade' && next.type === 'table' && next.columns) {
    // An empty shade isn't nothing: it's shaded, with every setting at its default.
    const column = { ...next.columns[index]! };
    if (subfield === 'scale') {
      column.shade = value === undefined ? {} : { scale: value as ShadeConfig['scale'] };
    } else if (value !== undefined || subfield !== undefined) {
      column.shade ??= {};
    }
    next = { ...next, columns: next.columns.with(index, column) };
  }
  if (top === 'shading' && index === 'scale' && next.type === 'matrix' && next.shading) {
    // The two scales share no settings.
    const { show, scale } = next.shading;
    next = { ...next, shading: { ...(show !== undefined && { show }), ...(scale && { scale }) } };
    if (Object.keys(next.shading!).length === 0) {
      delete next.shading;
    }
  }
  if (top === 'bins' && index === 'by' && next.type === 'distribution' && next.bins) {
    // A width only goes with bins by width, and a number of bins only with bins by number.
    const bins = { ...next.bins };
    delete bins.width;
    delete bins.count;
    next = { ...next, bins };
    if (Object.keys(bins).length === 0) {
      delete next.bins;
    }
  }
  if (top === 'history' && index !== undefined && next.type === 'number' && config.type === 'number' && config.history) {
    // An empty history is still shown, with every setting at its default.
    next = { ...next, history: next.history ?? {} };
  }
  if (top === 'title' && next.title) {
    const title = { ...next.title, text: next.title.text ?? '' };
    if (title.text === '' && Object.keys(title).length === 1) {
      next = { ...next };
      delete next.title;
    } else {
      next = { ...next, title };
    }
  }
  if (top === 'y' && next.type === 'series') {
    next = tidyAxes(next);
  }
  return next as T;
}

/** Gives each axis an ID, and removes a lone axis that has no settings. */
function tidyAxes(config: SeriesChartConfig): SeriesChartConfig {
  const y = config.y?.map((axis, i): YAxisConfig => ({ ...axis, id: axis.id ?? `axis${i + 1}` }));
  const referenced = [...config.series, ...(config.referenceLines ?? []), ...(config.highlights ?? [])].some(
    (item) => item.axis !== undefined,
  );
  if (y?.length === 1 && Object.keys(y[0]!).length === 1 && !referenced) {
    const next = { ...config };
    delete next.y;
    return next;
  }
  return { ...config, y };
}

export function addAxis(config: SeriesChartConfig): SeriesChartConfig {
  const first = config.y?.[0] ?? { id: 'axis1' };
  const id = first.id === 'axis2' ? 'axis1' : 'axis2';
  return { ...config, y: [first, { id, position: first.position === 'right' ? 'left' : 'right' }] };
}

/** Removes an axis. Whatever used it moves to the remaining one. */
export function removeAxis(config: SeriesChartConfig, index: number): SeriesChartConfig {
  const removed = config.y?.[index]?.id;
  const release = <T extends { axis?: string }>(item: T): T => {
    const next = { ...item };
    if (next.axis === removed) {
      delete next.axis;
    }
    return next;
  };
  const next: SeriesChartConfig = {
    ...config,
    y: config.y?.filter((_, i) => i !== index),
    series: config.series.map(release),
  };
  if (config.referenceLines) {
    next.referenceLines = config.referenceLines.map(release);
  }
  if (config.highlights) {
    next.highlights = config.highlights.map(release);
  }
  return tidyAxes(next);
}

export type Side = 'left' | 'right';

/** Which side an axis is on: as set, or left for the first and right for the second. */
export function axisSide(config: SeriesChartConfig, index: number): Side {
  return config.y?.[index]?.position ?? (index === 0 ? 'left' : 'right');
}

/** The index of the axis a series or reference line uses. Without one, the first. */
function axisIndex(config: SeriesChartConfig, axis: string | undefined): number {
  return Math.max(0, config.y?.findIndex((item) => item.id === axis) ?? 0);
}

/** Which side a series' axis is on. */
export function seriesSide(config: SeriesChartConfig, index: number): Side {
  return axisSide(config, axisIndex(config, config.series[index]?.axis));
}

/**
 * Puts a series on the axis on one side, adding that axis if there isn't one.
 * An axis left with nothing on it, and no settings of its own, goes away.
 */
export function setSeriesSide(config: SeriesChartConfig, index: number, side: Side): SeriesChartConfig {
  if (seriesSide(config, index) === side) {
    return config;
  }
  let next = config.y?.some((_, i) => axisSide(config, i) === side) ? config : addAxis(config);
  const target = next.y!.findIndex((_, i) => axisSide(next, i) === side);
  if (target < 0) {
    return config;
  }
  const release = <T extends { axis?: string }>(item: T): T => {
    const copy = { ...item };
    delete copy.axis;
    return copy;
  };
  // The first axis is the default, so a series on it needn't name it.
  const moved = (item: SeriesConfig) => (target === 0 ? release(item) : { ...item, axis: next.y![target]!.id });
  next = { ...next, series: next.series.map((item, i) => (i === index ? moved(item) : item)) };
  const users = [...next.series, ...(next.referenceLines ?? []), ...(next.highlights ?? [])];
  const unused = next.y!.findIndex(
    (axis, i) =>
      !users.some((item) => axisIndex(next, item.axis) === i) &&
      Object.keys(axis).every((key) => key === 'id' || key === 'position'),
  );
  if (unused < 0 || next.y!.length < 2) {
    return next;
  }
  // Everything is on the other axis now, which becomes the only one: everything uses it
  // without saying so, and it keeps its side, even when it was second.
  const kept = 1 - unused;
  const lone: YAxisConfig = { ...next.y![kept]! };
  if (axisSide(next, kept) === 'right') {
    lone.position = 'right';
  } else {
    delete lone.position;
  }
  const single: SeriesChartConfig = {
    ...next,
    y: next.y!.map((axis, i) => (i === kept ? lone : axis)),
    series: next.series.map(release),
  };
  if (next.referenceLines) {
    single.referenceLines = next.referenceLines.map(release);
  }
  if (next.highlights) {
    single.highlights = next.highlights.map(release);
  }
  return removeAxis(single, unused);
}

/** Whether a column can be drawn as Y values, judging by its type and then its first value. */
export function isNumeric(data: ChartData, column: number): boolean {
  if (numericTypes.has(data.columns[column]!.type)) {
    return true;
  }
  const first = data.rows.find((row) => row[column] !== null)?.[column];
  return typeof first === 'string' && parseNumber(first) !== null;
}

/** Adds a series like the last one, for the first numeric column that isn't in the chart yet. */
export function addSeries(config: SeriesChartConfig, data: ChartData): SeriesChartConfig {
  const numeric = data.columns.filter((_, i) => isNumeric(data, i)).map((column) => column.name);
  const used = new Set([config.x.column, ...config.series.map((series) => series.column)]);
  const last = config.series.at(-1);
  const column = numeric.find((name) => !used.has(name)) ?? numeric[0] ?? last?.column ?? '';
  const added: SeriesConfig = { type: last?.type ?? 'bar', column };
  if (last?.axis !== undefined) {
    added.axis = last.axis;
  }
  if (last?.splitBy) {
    added.splitBy = { column: last.splitBy.column };
  }
  return { ...config, series: [...config.series, added] };
}

/**
 * Drops the settings of a distribution that its new values can't use, after
 * they've changed to another column: where bins start and end belongs to the old
 * values, lines need numbers, and only text can be sorted.
 */
export function tidyDistribution(before: ChartConfig, after: ChartConfig, data: ChartData): ChartConfig {
  if (after.type !== 'distribution' || before.type !== 'distribution' || before.values.column === after.values.column) {
    return after;
  }
  const next = { ...after };
  delete next.bins;
  delete next[holdsNumbers(data, after.values.column) ? 'sort' : 'markers'];
  return next;
}

/** Whether a distribution of a column has bins and lines. Going by its type keeps ZIP codes as text. */
export function holdsNumbers(data: ChartData, name: string): boolean {
  return numericTypes.has(data.columns.find((column) => column.name === name)?.type ?? '');
}

/**
 * Drops the settings of an A/B test that a change has left without a meaning:
 * control, names, and colors belong to the old column's groups, the goal is one
 * of the steps, and each kind of test has its own settings.
 */
export function tidyAbTest(before: ChartConfig, after: ChartConfig): ChartConfig {
  if (after.type !== 'ab-test' || before.type !== 'ab-test') {
    return after;
  }
  const next: AbTestChartConfig = { ...after };
  if (before.groups.column !== after.groups.column) {
    next.groups = { column: after.groups.column };
  }
  if (next.goal !== undefined && !next.steps.slice(1).some(({ column }) => column === next.goal)) {
    delete next.goal;
  }
  if (next.test && before.test?.show !== next.test.show) {
    const { margin, detect, ...test } = next.test;
    next.test = {
      ...test,
      ...(needsMargin(test.show) && margin !== undefined && { margin }),
      ...(canDetect(test.show) && detect !== undefined && { detect }),
    };
    if (Object.keys(next.test).length === 0) {
      delete next.test;
    }
  }
  return next;
}

/** The most steps an A/B test can have. */
export const maxSteps = 10;

/** Adds a step to an A/B test, for the first number column that isn't one yet. */
export function addStep(config: AbTestChartConfig, data: ChartData): AbTestChartConfig {
  const used = new Set([config.groups.column, ...config.steps.map(({ column }) => column)]);
  const free = data.columns.filter(({ name }) => !used.has(name));
  const column = data.columns.find(({ name }, i) => !used.has(name) && isNumeric(data, i)) ?? free[0];
  return { ...config, steps: [...config.steps, { column: column?.name ?? '' }] };
}

type List = 'series' | 'referenceLines' | 'highlights' | 'colors' | 'colorRules' | 'columns' | 'steps';

export function addItem<T extends ChartConfig>(config: T, list: Exclude<List, 'series'>, item: unknown): T {
  const items = (config as Record<string, unknown>)[list] as unknown[] | undefined;
  return { ...config, [list]: [...(items ?? []), item] } as T;
}

/** Removes an item, and the list itself once it's empty. */
export function removeItem<T extends ChartConfig>(config: T, list: List, index: number): T {
  const items = ((config as Record<string, unknown>)[list] as unknown[]).filter((_, i) => i !== index);
  const next = { ...config, [list]: items } as Record<string, unknown>;
  if (items.length === 0 && list !== 'series') {
    delete next[list];
  }
  if (list === 'series' && config.type === 'series') {
    // Lines from Analyze stay with their series, or go with it.
    return moveAnalysis(next as unknown as SeriesChartConfig, (lines) =>
      lines.series === index ? null : { ...lines, series: lines.series - (lines.series > index ? 1 : 0) },
    ) as unknown as T;
  }
  return next as T;
}

type Analysis = NonNullable<SeriesChartConfig['analysis']>;
type Lines = NonNullable<Analysis['others']>[number];

/** Changes the lines that Analyze keeps for each series, or with null, takes them off. */
function moveAnalysis(config: SeriesChartConfig, change: (lines: Lines) => Lines | null): SeriesChartConfig {
  if (!config.analysis) {
    return config;
  }
  const { others = [], leaveOutLast, missingDates, ...own } = config.analysis;
  const [first, ...rest] = [own, ...others].flatMap((lines) => change(lines) ?? []);
  const next = { ...config };
  delete next.analysis;
  if (first) {
    next.analysis = {
      ...first,
      ...(leaveOutLast !== undefined && { leaveOutLast }),
      ...(missingDates && { missingDates }),
      ...(rest.length > 0 && { others: rest }),
    };
  }
  return next;
}

/** The columns a chart uses, by the part they play, so another type can use them for the same. */
interface Roles {
  /** Names things: X, slices, tiles, stages, or rows. */
  category?: string;
  /** Names things across the first: a matrix's columns. */
  category2?: string;
  /** The main measure. */
  value?: string;
  /** A second measure, such as a scatter plot's X. */
  value2?: string;
  format?: ValueFormat;
}

function rolesOf(config: ChartConfig): Roles {
  switch (config.type) {
    case 'series':
      return {
        category: config.x.column,
        value: config.series[0]?.column,
        value2: config.series[1]?.column,
        format: config.y?.[0]?.format,
      };
    case 'pie':
      return { category: config.slices.column, value: config.value.column, format: config.value.format };
    case 'treemap':
      return { category: config.tiles.column, value: config.value.column, format: config.value.format };
    case 'funnel':
      return { category: config.stages.column, value: config.value.column, format: config.value.format };
    case 'distribution':
      // Values that are already counted make bars by themselves.
      return config.counts
        ? { category: config.values.column, value: config.counts.column }
        : { value: config.values.column, value2: config.values.column, format: config.values.format };
    case 'ab-test':
      return { category: config.groups.column, value: config.goal ?? config.steps.at(-1)?.column };
    case 'table':
      // A table holds no roles, so the new type takes its columns from the data.
      return {};
    case 'matrix':
      return {
        category: config.rows.column,
        category2: config.columns.column,
        value: config.value.column,
        format: config.value.format,
      };
    case 'number':
      return { category: config.over?.column, value: config.value.column, format: config.value.format };
    case 'scatter':
      return {
        category: config.pointName ?? config.colorBy?.column,
        value: config.y.column,
        value2: config.x.column,
        format: config.y.format,
      };
  }
}

/**
 * Switches to another type of chart. The title, legend, and colors stay, and
 * columns carry over to the same part in the new type, or else come from the
 * data: names from text columns, and values from number columns.
 */
export function changeType(config: ChartConfig, type: ChartType, data: ChartData): ChartConfig {
  if (config.type === type) {
    return config;
  }
  const { version, title } = config;
  const shared = { version, ...(title && { title }) };
  // Funnels and treemaps start with one color and no legend, so these wait for a type that has them.
  const legend = 'legend' in config && config.legend ? { legend: config.legend } : {};
  const colors = 'colors' in config && config.colors ? { colors: config.colors } : {};
  const hidden = 'tooltip' in config && config.tooltip?.show === false ? { tooltip: { show: false } } : {};
  const roles = rolesOf(config);
  const numbers = data.columns.filter((_, i) => isNumeric(data, i)).map((column) => column.name);
  const names = data.columns.filter((_, i) => !isNumeric(data, i)).map((column) => column.name);
  const any = data.columns.map((column) => column.name);
  const category = roles.category ?? names[0] ?? any[0] ?? '';
  const value = roles.value ?? numbers.find((name) => name !== category) ?? numbers[0] ?? any[0] ?? '';
  const { format } = roles;

  switch (type) {
    case 'series': {
      const series: SeriesChartConfig = {
        ...shared,
        ...legend,
        ...colors,
        ...hidden,
        type: 'series',
        x: { column: category },
        ...(format && { y: [{ id: 'axis1', format }] }),
        series: [{ type: 'bar', column: value }],
      };
      return series;
    }
    case 'pie': {
      const pie: PieChartConfig = {
        ...shared,
        ...legend,
        ...colors,
        ...hidden,
        type: 'pie',
        slices: { column: category },
        value: { column: value, ...(format && { format }) },
      };
      return pie;
    }
    case 'treemap': {
      const treemap: TreemapChartConfig = {
        ...shared,
        ...hidden,
        type: 'treemap',
        tiles: { column: category },
        value: { column: value, ...(format && { format }) },
      };
      return treemap;
    }
    case 'scatter': {
      // Two measures: the second one, or another number column, goes across.
      const across = roles.value2 ?? numbers.find((name) => name !== value) ?? value;
      const scatter: ScatterChartConfig = {
        ...shared,
        ...legend,
        ...colors,
        ...hidden,
        type: 'scatter',
        x: { column: across },
        y: { column: value, ...(format && { format }) },
      };
      return scatter;
    }
    case 'distribution': {
      // A scatter plot's X is as good as its Y, and comes first.
      const measured = (config.type === 'scatter' ? roles.value2 : undefined) ?? value;
      // Bars of a count for each number are a distribution already.
      const counted = category !== value && holdsNumbers(data, category) && /count/i.test(value);
      const distribution: DistributionChartConfig = {
        ...shared,
        ...hidden,
        type: 'distribution',
        ...(counted
          ? { values: { column: category }, counts: { column: value } }
          : { values: { column: measured, ...(format && measured === value && { format }) } }),
      };
      return distribution;
    }
    case 'funnel': {
      const funnel: FunnelChartConfig = {
        ...shared,
        ...hidden,
        type: 'funnel',
        stages: { column: category },
        value: { column: value, ...(format && { format }) },
      };
      return funnel;
    }
    case 'ab-test': {
      // One row for each group, with its steps across in order.
      const groups = names[0] ?? category;
      const abTest: AbTestChartConfig = {
        ...shared,
        ...hidden,
        type: 'ab-test',
        groups: { column: groups },
        steps: [...new Set(numbers)]
          .filter((name) => name !== groups)
          .slice(0, maxSteps)
          .map((column) => ({ column })),
      };
      return abTest;
    }
    case 'matrix': {
      // A second name column goes across the top, if there is one.
      const across = roles.category2 ?? names.find((name) => name !== category) ?? category;
      const matrix: MatrixChartConfig = {
        ...shared,
        type: 'matrix',
        rows: { column: category },
        columns: { column: across },
        value: { column: value, ...(format && { format }) },
      };
      return matrix;
    }
    case 'number': {
      // A series chart's X puts its rows in order, as does a column of times.
      const over =
        config.type === 'series' ? roles.category : data.columns.find((column) => timeTypes.has(column.type))?.name;
      const number: NumberChartConfig = {
        ...shared,
        type: 'number',
        value: { column: value, ...(format && { format }) },
        ...(over && over !== value && { over: { column: over } }),
      };
      return number;
    }
    case 'table': {
      // Every column, as the query returns them.
      const table: TableChartConfig = { ...shared, type: 'table' };
      return table;
    }
  }
}

/** Moves an item up (-1) or down (1) its list. */
export function moveItem<T extends ChartConfig>(config: T, list: List, index: number, step: -1 | 1): T {
  const items = [...((config as Record<string, unknown>)[list] as unknown[])];
  const to = index + step;
  if (to < 0 || to >= items.length) {
    return config;
  }
  [items[index], items[to]] = [items[to], items[index]];
  return { ...config, [list]: items } as T;
}

/** A table's columns, with every column of the data if the config doesn't list them. */
export function tableColumnsOf(config: TableChartConfig, data: ChartData): TableColumnConfig[] {
  return config.columns ?? data.columns.map((column) => ({ column: column.name }));
}

/** The config with its columns listed, so that one column's settings can be changed. */
export function withTableColumns(config: TableChartConfig, data: ChartData): TableChartConfig {
  return { ...config, columns: tableColumnsOf(config, data) };
}

/** Leaves the list of columns out when it says no more than the default: every column, as they come. */
export function tidyTableColumns(config: TableChartConfig, data: ChartData): TableChartConfig {
  const { columns } = config;
  const plain =
    columns?.length === data.columns.length &&
    columns.every((item, i) => Object.keys(item).length === 1 && item.column === data.columns[i]!.name);
  if (!plain) {
    return config;
  }
  const next = { ...config };
  delete next.columns;
  return next;
}

/** Shows or hides a column. A column that appears again goes at the end. */
export function setColumnShown(
  config: TableChartConfig,
  data: ChartData,
  name: string,
  shown: boolean,
): TableChartConfig {
  const columns = tableColumnsOf(config, data);
  const next = shown ? [...columns, { column: name }] : columns.filter((item) => item.column !== name);
  if (next.length === 0) {
    return config; // A table needs a column.
  }
  return tidyTableColumns({ ...config, columns: next }, data);
}

/**
 * The X column's values, as the database printed them: dates and numbers in
 * order, and anything else in the query's order.
 */
export function xValues(config: SeriesChartConfig, data: ChartData): string[] {
  const column = data.columns.findIndex((item) => item.name === config.x.column);
  if (column < 0) {
    return [];
  }
  const values = [...new Set(data.rows.map((row) => row[column]).filter((value): value is string => value != null))];
  for (const parse of [parseTime, parseNumber]) {
    if (values.length > 0 && values.every((value) => parse(value) !== null)) {
      return values.sort((a, b) => parse(a)! - parse(b)!);
    }
  }
  return values;
}

/** A highlight over the latest X value, ready to change. */
export function newHighlight(config: SeriesChartConfig, data: ChartData): HighlightConfig {
  const latest = xValues(config, data).at(-1) ?? '';
  return { from: latest, to: latest };
}

/**
 * Turns a highlight to run along X or Y, with ends that fit: the latest X
 * value, or the middle third of the first axis's values, in round numbers.
 */
export function setHighlightAlong(config: SeriesChartConfig, data: ChartData, index: number, along: 'x' | 'y'): SeriesChartConfig {
  const item = config.highlights?.[index];
  if (!item || (item.along ?? 'x') === along) {
    return config;
  }
  const next: HighlightConfig = { ...item };
  delete next.axis;
  if (along === 'x') {
    delete next.along;
    Object.assign(next, newHighlight(config, data));
  } else {
    next.along = 'y';
    Object.assign(next, middleThird(config, data));
  }
  return { ...config, highlights: config.highlights!.map((other, i) => (i === index ? next : other)) };
}

function middleThird(config: SeriesChartConfig, data: ChartData): { from: number; to: number } {
  const first = config.y?.[0]?.id;
  const columns = config.series
    .filter((series) => series.axis === undefined || series.axis === first)
    .map((series) => data.columns.findIndex((column) => column.name === series.column));
  const values = data.rows.flatMap((row) => columns.map((i) => (row[i] == null ? null : parseNumber(row[i]!)))).filter((v) => v !== null);
  if (values.length === 0) {
    return { from: 0, to: 1 };
  }
  const [low, high] = [Math.min(...values), Math.max(...values)];
  const range = high - low || Math.abs(high) || 1;
  const step = 10 ** (Math.floor(Math.log10(range)) - 1);
  const round = (value: number) => Number((Math.round(value / step) * step).toPrecision(12));
  const [from, to] = [round(low + range / 3), round(low + (2 * range) / 3)];
  return to > from ? { from, to } : { from, to: from + step };
}
