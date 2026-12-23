import { parseTime } from '../format';
import type { ResolvedSeriesChart } from '../resolve';
import type { Analysis, LineName, Place } from './analysis';

/**
 * What an analysis adds to a chart, in the chart's own places along X, and
 * independent of any charting library.
 */
export interface Overlay {
  /** The series it's about: an index into the chart's series. */
  series: number;
  /** The expected range, in order of X. */
  band: { x: number; low: number; high: number }[];
  /** Null unless it shows. It's clear when the values can be told to move. */
  trend: { points: { x: number; y: number }[]; clear: boolean } | null;
  /** Values outside their range. */
  rings: { x: number; y: number; far: boolean }[];
  lines: { label: string; value: number }[];
  /** What the tooltip says about the value at a place. */
  expected: Map<number, { low: number; high: number; place: Place }>;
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

/** Puts the parts of an analysis to show in their places on a chart. Null if there's nothing to draw. */
export function makeOverlay(chart: ResolvedSeriesChart, analysis: Analysis, show: readonly LineName[]): Overlay | null {
  const series = analyzedSeries(chart, analysis);
  const { summary, values, trend, change } = analysis;
  if (series < 0 || !summary || isStacked(chart, series)) {
    return null;
  }
  const placeOf = findPlaces(chart, series, analysis.step === 'hour');
  const placed = values
    .flatMap((value) => {
      const x = placeOf(value.at);
      return x === null ? [] : [{ ...value, x }];
    })
    .sort((a, b) => a.x - b.x);
  // A log scale has no place for zero, so there the range stops at the lowest value.
  const log = chart.axes[chart.series[series]!.axis]!.scale === 'log';
  const floor = log ? summary.lowest.value : -Infinity;

  const judged = placed.flatMap(({ x, low, high, place: side }) =>
    low === null || high === null || side === null ? [] : [{ x, low, high, place: side }],
  );
  const showBand = show.includes('range');
  const level = placed.filter((value) => !log || value.trend > 0).map((value) => ({ x: value.x, y: value.trend }));
  const overlay: Overlay = {
    series,
    band: showBand
      ? judged.filter(({ high }) => high >= floor).map(({ x, low, high }) => ({ x, low: Math.max(low, floor), high }))
      : [],
    trend:
      show.includes('trend') && trend && level.length > 1
        ? { points: level, clear: change !== null || trend.direction === 'increasing' || trend.direction === 'decreasing' }
        : null,
    rings: show.includes('outside')
      ? placed
          // A date without a row has nothing to put a ring around.
          .filter((value) => !value.filled && (value.place === 'above' || value.place === 'below'))
          .map(({ x, value, far = false }) => ({ x, y: value, far }))
      : [],
    lines: [
      ...(show.includes('average') ? [{ label: 'Average', value: summary.average }] : []),
      ...(show.includes('median') ? [{ label: 'Median', value: summary.median }] : []),
    ].filter(({ value }) => !log || value > 0),
    expected: new Map(showBand ? judged.map(({ x, ...expected }) => [x, expected]) : []),
  };
  const { band, rings, lines } = overlay;
  return band.length > 1 || overlay.trend || rings.length > 0 || lines.length > 0 ? overlay : null;
}

/** Finds the places of an analysis' dates along X, whichever way the chart arranges them. */
function findPlaces({ x, series }: ResolvedSeriesChart, index: number, hourly: boolean): (date: string) => number | null {
  const name = (time: number) => new Date(time).toISOString().slice(0, hourly ? 16 : 10);
  const places = new Map<string, number>();
  const add = (time: number | null, place: number) => {
    if (time !== null && !places.has(name(time))) {
      places.set(name(time), place);
    }
  };
  if (x.type === 'category') {
    x.texts.forEach((text, i) => add(text === null ? null : parseTime(text), i));
    return (date) => places.get(date) ?? null;
  }
  if (x.type === 'number') {
    return () => null;
  }
  const own = series[index]!.points;
  own.forEach((point) => add(point.x, point.x));
  // Days may be written with a time, such as 05:00. A day without a row goes at the same time.
  const offset = own[0] ? own[0].x - parseTime(name(own[0].x))! : 0;
  return (date) => places.get(date) ?? (parseTime(date) ?? 0) + offset;
}
