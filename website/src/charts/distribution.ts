import type { DistributionChartConfig } from './config';

/*
 * The arithmetic of distributions: counting values, percentiles, and bins. It
 * knows nothing about configs' problems, formats, or drawing.
 */

/** A value and how many have it. */
export interface Counted {
  value: number;
  count: number;
}

/** More bars than this are too thin to read. */
export const maxBars = 200;
/** Whole numbers that span fewer than this get a bar each. */
const maxSingles = 30;

/** Adds up the counts of equal values, and sorts them from the smallest. */
export function countValues(items: Iterable<Counted>): Counted[] {
  const counts = new Map<number, number>();
  for (const { value, count } of items) {
    // Negative zero is zero.
    counts.set(value + 0, (counts.get(value + 0) ?? 0) + count);
  }
  return [...counts]
    .filter(([, count]) => count > 0)
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => a.value - b.value);
}

/**
 * The value that a percentage of the population is at or below. Between two
 * values it takes the point in proportion, as Excel's PERCENTILE.INC and
 * Postgres's percentile_cont do.
 */
export function percentile(values: Counted[], percent: number): number {
  const total = values.reduce((sum, { count }) => sum + count, 0);
  const place = (percent / 100) * (total - 1);
  const before = Math.floor(tidy(place));
  const lower = valueAt(values, before);
  const part = place - before;
  return part <= 0 ? lower : lower + (valueAt(values, Math.min(before + 1, total - 1)) - lower) * part;
}

function valueAt(values: Counted[], index: number): number {
  let passed = 0;
  for (const { value, count } of values) {
    passed += count;
    if (index < passed) {
      return value;
    }
  }
  return values.at(-1)!.value;
}

export function average(values: Counted[]): number {
  const total = values.reduce((sum, { count }) => sum + count, 0);
  return values.reduce((sum, { value, count }) => sum + value * (count / total), 0);
}

/** Bars of one width, side by side. Each holds the values from its start up to the next bar's. */
export interface Bins {
  type: 'bins';
  start: number;
  width: number;
  counts: number[];
  /** How many come before the first bin, and after the last. */
  under: number;
  over: number;
  /** Whether bins hold whole numbers only, so 20 to under 25 is 20 to 24. */
  whole: boolean;
}

/** One bar for each value, evenly spaced, for values that aren't whole. */
interface Singles {
  type: 'singles';
  values: Counted[];
}

export type Bars = Bins | Singles | { type: 'too-many'; bars: number };

/** Sorts values into bars, each value into exactly one. The values are sorted, and there's at least one. */
export function makeBars(values: Counted[], settings: DistributionChartConfig['bins'] = {}): Bars {
  const { by = 'auto', from, to } = settings;
  const min = values[0]!.value;
  const max = values.at(-1)!.value;
  const whole = values.every(({ value }) => Number.isSafeInteger(value));
  const fewWhole = whole && max - min < maxSingles;

  // A tail is far from the rest: past the middle 98% by more than half its width.
  const [low, high] = [percentile(values, 1), percentile(values, 99)];
  const middle = high - low;
  const gathers = middle > 0 && !fewWhole;
  const first = from ?? (gathers && low - min > middle / 2 ? low : min);
  const last = to ?? (gathers && max - high > middle / 2 ? high : max);

  let width: number;
  if (by === 'value' || (by === 'auto' && ((whole && last - first < maxSingles) || min === max))) {
    if (!whole) {
      return values.length > maxBars ? { type: 'too-many', bars: values.length } : { type: 'singles', values };
    }
    width = 1;
  } else if (by === 'width' && settings.width !== undefined) {
    width = settings.width;
  } else if (by === 'count' && settings.count !== undefined) {
    width = roundWidth((last - first) / settings.count, whole);
  } else {
    // Freedman and Diaconis's rule, held to between about 8 and 30 bins. Rounding can add or remove a few.
    const spread = percentile(values, 75) - percentile(values, 25);
    const total = values.reduce((sum, { count }) => sum + count, 0);
    const span = last - first;
    const ideal = spread > 0 ? (2 * spread) / Math.cbrt(total) : span / 20;
    width = roundWidth(Math.min(Math.max(ideal, span / 25), span / 10), whole);
  }

  const start = from ?? tidy(Math.floor(tidy(first / width)) * width);
  const place = (value: number) => tidy((value - start) / width);
  const bins = Math.max(1, to === undefined ? Math.floor(place(last)) + 1 : Math.ceil(place(to)));
  if (bins > maxBars) {
    return { type: 'too-many', bars: bins };
  }
  const counts = Array.from({ length: bins }, () => 0);
  let under = 0;
  let over = 0;
  for (const { value, count } of values) {
    // A value on an edge goes into the bin above it.
    const bin = Math.floor(place(value));
    if (bin < 0) {
      under += count;
    } else if (bin >= bins) {
      over += count;
    } else {
      counts[bin]! += count;
    }
  }
  const wholeBins = whole && Number.isInteger(width) && Number.isInteger(start);
  return { type: 'bins', start, width, counts, under, over, whole: wholeBins };
}

/** The width closest to another that reads well: 1, 2, or 5, times a power of ten. */
function roundWidth(width: number, whole: boolean): number {
  if (!(width > 0) || (whole && width <= 1)) {
    return 1;
  }
  const power = 10 ** Math.floor(Math.log10(width));
  // Closest in proportion, so 3 is as far from 1.5 as from 6.
  const distance = (step: number) => Math.abs(Math.log((step * power) / width));
  const step = [1, 2, 5, 10].reduce((best, next) => (distance(next) < distance(best) ? next : best));
  return tidy(step * power);
}

/** Drops the noise at the end of sums of decimals, such as in 0.1 + 0.2. */
export const tidy = (value: number) => Number(value.toPrecision(12));

/** How many decimals it takes to write a number in full. */
export function decimalsOf(value: number): number {
  const [digits = '', power = '0'] = String(value).split('e');
  return Math.max(0, (digits.split('.')[1]?.length ?? 0) - Number(power));
}

export interface PlacedLabel {
  left: number;
  /** Counted from the bars up. */
  row: number;
}

/** How many ways of placing labels to try. Enough for every way with a few lines, and quick with many. */
const maxTries = 5000;

/**
 * Finds places for the labels of vertical lines, within a width and some rows,
 * for as many as it can. Labels never overlap, and no line crosses the label of
 * another. Each is centered on its line if it can be, or else beside it. The
 * first is the most important, and only goes without a label if it can't fit at
 * all. One without a place gets null.
 */
export function placeLabels(lines: { at: number; width: number }[], width: number, rows: number): (PlacedLabel | null)[] {
  type Placed = PlacedLabel & { at: number; right: number };
  const gap = 8;
  const fits = (label: Placed, other: Placed) => {
    if (label.row === other.row) {
      return label.right + gap <= other.left || label.left >= other.right + gap;
    }
    // The line of the higher label passes the lower one.
    const [lower, higher] = label.row < other.row ? [label, other] : [other, label];
    return higher.at <= lower.left - 3 || higher.at >= lower.right + 3;
  };

  let best: (Placed | null)[] = lines.map(() => null);
  let most = 0;
  let tries = 0;
  const place = (chosen: (Placed | null)[], count: number) => {
    const next = lines[chosen.length];
    if (!next) {
      if (count > most) {
        [best, most] = [chosen, count];
      }
      return;
    }
    // Stop once everything has a place, or this way can't do better.
    if (tries++ > maxTries || most === lines.length || count + lines.length - chosen.length <= most) {
      return;
    }
    const { at, width: length } = next;
    // Centered on its line, or beside it, but never past the edges.
    const lefts = [at - length / 2, at - length - 4, at + 4].map((left) => Math.min(Math.max(left, 0), width - length));
    let placed = false;
    for (let row = 0; row < rows; row++) {
      for (const left of new Set(lefts)) {
        const label = { at, left, right: left + length, row };
        if (length <= width && chosen.every((other) => !other || fits(label, other))) {
          placed = true;
          place([...chosen, label], count + 1);
        }
      }
    }
    if (chosen.length > 0 || !placed) {
      place([...chosen, null], count);
    }
  };
  place([], 0);
  return best.map((label) => label && { left: label.left, row: label.row });
}
