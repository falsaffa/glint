import { parseNumber, parseTime } from '../format';
import type { ResolvedSeriesChart } from '../resolve';
import type { Analysis, LineName, LineStyles } from './analysis';
import { percentileName, writeRSquared } from './words';

/**
 * What an analysis adds to a chart, in the chart's own places along X, and
 * independent of any charting library.
 */
export interface Overlay {
  /** The series it's about: an index into the chart's series. */
  series: number;
  /** The range, in order of X. */
  band: { x: number; low: number; high: number }[];
  /** Null unless it shows. */
  trend: { points: { x: number; y: number }[]; label: string } | null;
  /** Values outside the range. */
  rings: { x: number; y: number }[];
  /** Level lines, from the one whose label matters most. */
  lines: { kind: 'average' | 'median' | 'percentile'; label: string; value: number }[];
  /** The range at each place, for the tooltip. */
  ranges: Map<number, { low: number; high: number }>;
  styles: LineStyles;
}

/** The series an analysis is about: an index into the chart's series, or -1. */
export function analyzedSeries({ config, series }: ResolvedSeriesChart, { settings }: Analysis): number {
  return series.findIndex(
    (item) => settings && item.config === config.series[settings.series] && item.group === settings.group,
  );
}

/** Lines at the values of a stacked series would be at the wrong height, since its bars don't start at zero. */
const isStacked = (chart: ResolvedSeriesChart, series: number) =>
  chart.series[series]?.config.stack !== undefined;

/**
 * Puts the parts of an analysis to show in their places on a chart, along with
 * whichever percentiles it was asked for. Null if there's nothing to draw.
 */
export function makeOverlay(
  chart: ResolvedSeriesChart,
  analysis: Analysis,
  show: readonly LineName[],
  styles: LineStyles = {},
): Overlay | null {
  const series = analyzedSeries(chart, analysis);
  const { summary, values } = analysis;
  if (series < 0 || !summary || isStacked(chart, series)) {
    return null;
  }
  const placeOf = findPlaces(chart);
  const placed = values
    .flatMap((value) => {
      const x = placeOf(value.at);
      return x === null ? [] : [{ ...value, x }];
    })
    .sort((a, b) => a.x - b.x);
  // A log scale has no place for zero, so there the range stops at the lowest value.
  const log = chart.axes[chart.series[series]!.axis]!.scale === 'log';
  const floor = log ? summary.lowest.value : -Infinity;

  // Several values can be at one place, where the range and the trend are the same for each.
  const ranges = new Map(
    show.includes('range')
      ? placed.flatMap(({ x, low, high }) => (low === null || high === null ? [] : [[x, { low, high }] as const]))
      : [],
  );
  const heights = new Map(
    show.includes('trend') ? placed.flatMap(({ x, trend }) => (trend === null || (log && trend <= 0) ? [] : [[x, trend] as const])) : [],
  );
  const overlay: Overlay = {
    series,
    band: [...ranges].filter(([, { high }]) => high >= floor).map(([x, { low, high }]) => ({ x, low: Math.max(low, floor), high })),
    trend:
      heights.size > 1
        ? { points: [...heights].map(([x, y]) => ({ x, y })), label: `Trend, R² ${writeRSquared(analysis.trend?.rSquared ?? null)}` }
        : null,
    rings: show.includes('outside')
      ? placed.filter(({ place }) => place === 'above' || place === 'below').map(({ x, value }) => ({ x, y: value }))
      : [],
    lines: [
      ...(show.includes('average') ? [{ kind: 'average' as const, label: 'Average', value: summary.average }] : []),
      ...(show.includes('median') ? [{ kind: 'median' as const, label: 'Median', value: summary.median }] : []),
      ...summary.percentiles.map(({ percent, value }) => ({
        kind: 'percentile' as const,
        label: `${percentileName(percent)} percentile`,
        value,
      })),
    ].filter(({ value }) => !log || value > 0),
    ranges,
    styles,
  };
  const { band, trend, rings, lines } = overlay;
  return band.length > 1 || trend || rings.length > 0 || lines.length > 0 ? overlay : null;
}

/** Finds where the chart puts what X holds, whichever way it arranges it. */
function findPlaces({ x }: ResolvedSeriesChart): (at: string | null) => number | null {
  if (x.type === 'category') {
    const places = new Map(x.texts.map((text, i) => [text, i]));
    return (at) => places.get(at) ?? null;
  }
  const parse = x.type === 'time' ? parseTime : parseNumber;
  return (at) => (at === null ? null : parse(at));
}
