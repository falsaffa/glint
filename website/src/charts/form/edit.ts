import type { ChartConfig, SeriesConfig, YAxisConfig } from '../config';
import type { Path } from '../jsonSchema';
import { parseNumber } from '../format';
import type { ChartData } from '../resolve';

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

export function setValue(config: ChartConfig, path: Path, value: unknown): ChartConfig {
  let next = setAt(config, path, value) as ChartConfig;
  const [top, index, field, subfield] = path;

  if (top === 'series' && typeof index === 'number') {
    const edit = (change: (series: SeriesConfig) => void) => {
      const series = { ...next.series[index]! };
      change(series);
      next = { ...next, series: next.series.with(index, series) };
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
  if (top === 'y') {
    next = tidyAxes(next);
  }
  return next;
}

/** Gives each axis an ID, and removes a lone axis that has no settings. */
function tidyAxes(config: ChartConfig): ChartConfig {
  const y = config.y?.map((axis, i): YAxisConfig => ({ ...axis, id: axis.id ?? `axis${i + 1}` }));
  const referenced = [...config.series, ...(config.referenceLines ?? [])].some((item) => item.axis !== undefined);
  if (y?.length === 1 && Object.keys(y[0]!).length === 1 && !referenced) {
    const next = { ...config };
    delete next.y;
    return next;
  }
  return { ...config, y };
}

export function addAxis(config: ChartConfig): ChartConfig {
  const first = config.y?.[0] ?? { id: 'axis1' };
  const id = first.id === 'axis2' ? 'axis1' : 'axis2';
  return { ...config, y: [first, { id, position: first.position === 'right' ? 'left' : 'right' }] };
}

/** Removes an axis. Whatever used it moves to the remaining one. */
export function removeAxis(config: ChartConfig, index: number): ChartConfig {
  const removed = config.y?.[index]?.id;
  const release = <T extends { axis?: string }>(item: T): T => {
    const next = { ...item };
    if (next.axis === removed) {
      delete next.axis;
    }
    return next;
  };
  const next: ChartConfig = {
    ...config,
    y: config.y?.filter((_, i) => i !== index),
    series: config.series.map(release),
  };
  if (config.referenceLines) {
    next.referenceLines = config.referenceLines.map(release);
  }
  return tidyAxes(next);
}

const numericTypes = new Set(['int2', 'int4', 'int8', 'float4', 'float8', 'numeric']);

/** Whether a column can be drawn as Y values, judging by its type and then its first value. */
export function isNumeric(data: ChartData, column: number): boolean {
  if (numericTypes.has(data.columns[column]!.type)) {
    return true;
  }
  const first = data.rows.find((row) => row[column] !== null)?.[column];
  return typeof first === 'string' && parseNumber(first) !== null;
}

/** Adds a series like the last one, for the first numeric column that isn't in the chart yet. */
export function addSeries(config: ChartConfig, data: ChartData): ChartConfig {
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

export function addItem(config: ChartConfig, list: 'referenceLines' | 'colors', item: unknown): ChartConfig {
  return { ...config, [list]: [...(config[list] ?? []), item] };
}

/** Removes an item, and the list itself once it's empty. */
export function removeItem(config: ChartConfig, list: 'series' | 'referenceLines' | 'colors', index: number): ChartConfig {
  const items = (config[list] as unknown[]).filter((_, i) => i !== index);
  const next = { ...config, [list]: items } as ChartConfig;
  if (items.length === 0 && list !== 'series') {
    delete next[list];
  }
  return next;
}
