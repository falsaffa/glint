import type { HighlightConfig } from './config';
import { parseNumber, parseTime } from './format';
import type { ResolvedSeriesChart } from './resolve';

/**
 * A highlight placed on a chart's data. Along X it covers whole values: from
 * halfway to the value before its first to halfway to the value after its last.
 */
export type PlacedHighlight = {
  /** Its place in the config's list. */
  index: number;
  config: HighlightConfig;
  label: string;
  note: string;
  showLabel: boolean;
} & (
  | {
      along: 'x';
      /** On a category axis, the first and last categories. Otherwise, where it starts and ends, already widened. */
      start: number;
      end: number;
    }
  | {
      along: 'y';
      /** An index into the chart's axes. */
      axis: number;
      low: number;
      high: number;
    }
);

/** A highlight the chart can't draw, and why, for the form. */
export interface HiddenHighlight {
  index: number;
  reason: string;
}

export interface Highlights {
  placed: PlacedHighlight[];
  hidden: HiddenHighlight[];
}

const quote = (value: string | number) => (typeof value === 'number' ? String(value) : `“${value}”`);

/** Places a chart's highlights on its data. Those outside it are hidden, and say why. */
export function placeHighlights(chart: Omit<ResolvedSeriesChart, 'highlights'>): Highlights {
  const placed: PlacedHighlight[] = [];
  const hidden: HiddenHighlight[] = [];
  const xs = [...new Set(chart.series.flatMap((series) => series.points.map((point) => point.x)))].sort((a, b) => a - b);

  (chart.config.highlights ?? []).forEach((config, index) => {
    const common = {
      index,
      config,
      label: config.label?.trim() ?? '',
      note: config.note?.trim() ?? '',
      showLabel: config.showLabel ?? true,
    };
    const hide = (reason: string) => hidden.push({ index, reason });

    if (config.along === 'y') {
      const axis = Math.max(0, chart.axes.findIndex((item) => item.id === config.axis));
      const { min, max } = chart.axes[axis]!;
      const [low, high] = [Number(config.from), Number(config.to)].sort((a, b) => a - b) as [number, number];
      if (!Number.isFinite(low) || !Number.isFinite(high)) {
        return hide('Along Y, it needs two numbers.');
      }
      if ((max !== undefined && low > max) || (min !== undefined && high < min)) {
        return hide("Outside the axis's range.");
      }
      placed.push({ ...common, along: 'y', axis, low, high });
      return;
    }

    if (chart.x.type === 'category') {
      const find = (value: string | number) => categoryOf(chart.x as CategoryX, value);
      const [first, last] = [find(config.from), find(config.to)];
      if (first === null || last === null) {
        const missing = [first === null && config.from, last === null && config.to].filter((v) => v !== false);
        const names = [...new Set(missing)].map((value) => quote(value as string | number));
        return hide(`${names.join(' and ')} ${names.length > 1 ? "aren't" : "isn't"} in the current result.`);
      }
      placed.push({ ...common, along: 'x', start: Math.min(first, last), end: Math.max(first, last) });
      return;
    }

    const read = chart.x.type === 'time' ? parseTime : parseNumber;
    const ends = [config.from, config.to].map((value) => read(String(value)));
    const unread = [config.from, config.to].filter((_, i) => ends[i] === null);
    if (unread.length > 0) {
      const kind = chart.x.type === 'time' ? 'a date' : 'a number';
      return hide(`${unread.map(quote).join(' and ')} ${unread.length > 1 ? "aren't" : "isn't"} ${kind}.`);
    }
    const [from, to] = (ends as number[]).sort((a, b) => a - b) as [number, number];
    if (xs.length === 0 || to < xs[0]! || from > xs.at(-1)!) {
      return hide('Not in the current result.');
    }
    placed.push({ ...common, along: 'x', start: widen(xs, from, -1), end: widen(xs, to, 1) });
  });
  return { placed, hidden };
}

type CategoryX = Extract<ResolvedSeriesChart['x'], { type: 'category' }>;

/** Finds a category by its value as the database printed it, as it's shown, or as the same date. */
function categoryOf(x: CategoryX, value: string | number): number | null {
  const text = String(value);
  const exact = x.texts.indexOf(text);
  if (exact >= 0) {
    return exact;
  }
  const shown = x.labels.indexOf(text);
  if (shown >= 0) {
    return shown;
  }
  const time = parseTime(text);
  if (time !== null) {
    const same = x.texts.findIndex((item) => item !== null && parseTime(item) === time);
    if (same >= 0) {
      return same;
    }
  }
  const number = typeof value === 'number' ? value : parseNumber(text);
  if (number !== null) {
    const same = x.texts.findIndex((item) => item !== null && parseNumber(item) === number);
    if (same >= 0) {
      return same;
    }
  }
  return null;
}

/**
 * Moves an end out to cover the whole of its value: halfway to the next value
 * that way, or as far as the step on the other side for the first or last. An
 * end between values stays where it is.
 */
function widen(xs: number[], at: number, way: -1 | 1): number {
  const i = xs.indexOf(at);
  if (i < 0 || xs.length < 2) {
    return at;
  }
  const next = xs[i + way];
  const step = next === undefined ? Math.abs(xs[i]! - xs[i - way]!) : Math.abs(next - xs[i]!);
  return at + (way * step) / 2;
}

/** The highlights along X that hold a place on the X axis. */
export function stretchesAt(highlights: Highlights, x: number): Extract<PlacedHighlight, { along: 'x' }>[] {
  return highlights.placed.filter(
    (item): item is Extract<PlacedHighlight, { along: 'x' }> => item.along === 'x' && item.start <= x && x <= item.end,
  );
}

/** The zones on an axis that hold a value. */
export function zonesHolding(highlights: Highlights, axis: number, value: number): Extract<PlacedHighlight, { along: 'y' }>[] {
  return highlights.placed.filter(
    (item): item is Extract<PlacedHighlight, { along: 'y' }> =>
      item.along === 'y' && item.axis === axis && item.low <= value && value <= item.high,
  );
}
