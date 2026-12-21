import type { ChartConfig, ChartType, PieChartConfig, SeriesChartConfig, SeriesConfig, YAxisConfig } from '../config';
import type { Path } from '../jsonSchema';
import { parseNumber } from '../format';
import { numericTypes, type ChartData } from '../resolve';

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
    }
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
  const referenced = [...config.series, ...(config.referenceLines ?? [])].some((item) => item.axis !== undefined);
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
  return tidyAxes(next);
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

export function addItem<T extends ChartConfig>(config: T, list: 'referenceLines' | 'colors', item: unknown): T {
  const items = (config as Record<string, unknown>)[list] as unknown[] | undefined;
  return { ...config, [list]: [...(items ?? []), item] } as T;
}

/** Removes an item, and the list itself once it's empty. */
export function removeItem<T extends ChartConfig>(config: T, list: 'series' | 'referenceLines' | 'colors', index: number): T {
  const items = ((config as Record<string, unknown>)[list] as unknown[]).filter((_, i) => i !== index);
  const next = { ...config, [list]: items } as Record<string, unknown>;
  if (items.length === 0 && list !== 'series') {
    delete next[list];
  }
  return next as T;
}

/**
 * Switches to another type of chart. Settings that every type has are kept,
 * and the columns carry over where they can.
 */
export function changeType(config: ChartConfig, type: ChartType): ChartConfig {
  if (config.type === type) {
    return config;
  }
  const { version, title, legend, colors } = config;
  const shared = { version, ...(title && { title }), ...(legend && { legend }), ...(colors && { colors }) };
  const hidden = config.tooltip?.show === false ? { tooltip: { show: false } } : {};
  if (config.type === 'series') {
    const first = config.series[0]!;
    const format = config.y?.[0]?.format;
    const pie: PieChartConfig = {
      ...shared,
      ...hidden,
      type: 'pie',
      slices: { column: config.x.column },
      value: { column: first.column, ...(format && { format }) },
    };
    return pie;
  }
  const format = config.value.format;
  const series: SeriesChartConfig = {
    ...shared,
    ...hidden,
    type: 'series',
    x: { column: config.slices.column },
    ...(format && { y: [{ id: 'axis1', format }] }),
    series: [{ type: 'bar', column: config.value.column }],
  };
  return series;
}
