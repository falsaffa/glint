import { numberFormatter } from './format';
import type { NumberComparison, ResolvedNumberChart } from './resolve';

/*
 * A number chart's comparison in words. They say higher, lower, or the same,
 * and never whether that's good: only the config's color does, and the words
 * and the arrow still say which way it went.
 */

/** What's shown for NULL, never 0. */
export const noValue = 'No value';

/** What it's compared with, as it follows a number: "last month", "in Feb 2026", or "target". */
function against({ label, isPlace }: NumberComparison): string {
  return isPlace ? `in ${label}` : label;
}

/** The line below the number, such as "12.7% from $1,100 last month", with its arrow, if any. */
export function comparisonLine(chart: ResolvedNumberChart): { arrow: '▲' | '▼' | null; words: string } | null {
  const { comparison } = chart;
  if (!comparison) {
    return null;
  }
  if (comparison.text === null) {
    return { arrow: null, words: 'No value to compare with' };
  }
  const { change } = comparison;
  if (!change) {
    return { arrow: null, words: `Compared with ${comparison.text} ${against(comparison)}` };
  }
  if (change.direction === 'same') {
    return { arrow: null, words: `Same as ${comparison.label}` };
  }
  return {
    arrow: change.direction === 'up' ? '▲' : '▼',
    words: `${changeText(chart)} from ${comparison.text} ${against(comparison)}`,
  };
}

/** The change as the config shows it: a percentage, a difference, or both. */
function changeText(chart: ResolvedNumberChart): string {
  const change = chart.comparison!.change!;
  const show = chart.config.compare?.show ?? 'percent';
  if (show === 'difference' || change.percent === null) {
    return change.difference;
  }
  return show === 'both' ? `${change.difference} (${change.percent})` : change.percent;
}

/** What a person would read, for screen readers: "Revenue: $1,240, up 12.7% from $1,100 last month." */
export function describeNumber(chart: ResolvedNumberChart): string {
  const title = chart.config.title ? `${chart.config.title.text}. ` : '';
  const label = chart.config.value.label;
  let sentence = `${title}${label ? `${label}: ` : ''}${chart.text ?? noValue}`;
  const { comparison } = chart;
  if (comparison) {
    const change = comparison.change;
    if (comparison.text === null) {
      sentence += ', with no value to compare with';
    } else if (!change) {
      sentence += `, compared with ${comparison.text} ${against(comparison)}`;
    } else if (change.direction === 'same') {
      sentence += `, the same as ${comparison.label}`;
    } else {
      sentence += `, ${change.direction} ${changeText(chart)} from ${comparison.text} ${against(comparison)}`;
    }
  }
  const history = describeHistory(chart);
  return `${sentence}.${history ? ` ${history}` : ''}`;
}

/** How it got there: "From Jan 2026 to Dec 2026, it went from $860 to $1,240, lowest $790 in Feb 2026." */
export function describeHistory(chart: ResolvedNumberChart): string | null {
  const known = (chart.history?.points ?? []).filter((point) => point.y !== null);
  if (known.length < 2) {
    return null;
  }
  const write = numberFormatter(chart.config.value.format);
  const [first, last] = [known[0]!, known.at(-1)!];
  let sentence = `From ${first.place} to ${last.place}, it went from ${write(first.text!)} to ${write(last.text!)}`;
  // The lowest or highest along the way, unless it's at either end.
  const between = known.slice(1, -1);
  const lowest = between.reduce<(typeof known)[number] | null>((low, point) => (low === null || point.y! < low.y! ? point : low), null);
  const highest = between.reduce<(typeof known)[number] | null>((high, point) => (high === null || point.y! > high.y! ? point : high), null);
  const ends = Math.min(first.y!, last.y!);
  const tops = Math.max(first.y!, last.y!);
  if (lowest && lowest.y! < ends) {
    sentence += `, lowest ${write(lowest.text!)} in ${lowest.place}`;
  } else if (highest && highest.y! > tops) {
    sentence += `, highest ${write(highest.text!)} in ${highest.place}`;
  }
  return `${sentence}.`;
}
