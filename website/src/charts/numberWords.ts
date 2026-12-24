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
  return `${sentence}.`;
}
