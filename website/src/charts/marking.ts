import type { ChartPlace } from './compile';
import type { HighlightConfig } from './config';
import { parseNumber, parseTime } from './format';
import type { ResolvedSeriesChart } from './resolve';

/** A drag across a chart, from where it started to where the pointer is. */
export interface Drag {
  start: ChartPlace;
  end: ChartPlace;
}

/** A drag read both ways, and the way it went. Either can be chosen, for a drag that went the wrong way. */
export interface MarkedDrag {
  along: 'x' | 'y';
  x: HighlightConfig;
  y: HighlightConfig;
}

/** Below this many pixels, a drag is a click, which marks the one X value under it. */
const clickSize = 4;

/**
 * Reads a drag as a highlight. Mostly sideways marks along X on a vertical
 * chart, and mostly up or down marks a zone. On a horizontal chart, the other
 * way round. Along X it snaps to whole values, and along Y to a tenth of the
 * step between the axis's labels, on the axis on the side the drag started.
 *
 * `xValues` are the X values in the result, as the database printed them, in order.
 */
export function readDrag(chart: ResolvedSeriesChart, xValues: string[], { start, end }: Drag): MarkedDrag {
  const horizontal = chart.config.orientation === 'horizontal';
  const [dx, dy] = [Math.abs(end.pixel[0] - start.pixel[0]), Math.abs(end.pixel[1] - start.pixel[1])];
  const sideways = dx >= dy;
  const along = Math.max(dx, dy) < clickSize ? 'x' : sideways !== horizontal ? 'x' : 'y';
  return { along, x: readX(chart, xValues, start.x, end.x), y: readY(chart, start, end) };
}

function readX(chart: ResolvedSeriesChart, xValues: string[], a: number, b: number): HighlightConfig {
  if (chart.x.type === 'category') {
    const { texts, labels } = chart.x;
    const at = (i: number) => {
      const index = Math.min(Math.max(Math.round(i), 0), labels.length - 1);
      return texts[index] ?? labels[index] ?? '';
    };
    const [first, last] = [Math.min(a, b), Math.max(a, b)];
    return { from: at(first), to: at(last) };
  }
  const parse = chart.x.type === 'time' ? parseTime : parseNumber;
  const values = xValues.map((text) => ({ text, value: parse(text) })).filter((item) => item.value !== null);
  const nearest = (x: number) =>
    values.reduce((best, item) => (Math.abs(item.value! - x) < Math.abs(best.value! - x) ? item : best), values[0]!);
  if (values.length === 0) {
    return { from: '', to: '' };
  }
  const [first, last] = [nearest(Math.min(a, b)), nearest(Math.max(a, b))];
  // A number axis takes numbers, as the form does.
  const write = (item: { text: string; value: number | null }) => (chart.x.type === 'number' ? item.value! : item.text);
  return { from: write(first), to: write(last) };
}

function readY(chart: ResolvedSeriesChart, start: ChartPlace, end: ChartPlace): HighlightConfig {
  const axis = axisOnSide(chart, start);
  const step = start.ySteps[axis];
  const round = (value: number) => (step ? roundTo(value, step / 10) : Number(value.toPrecision(2)));
  const [low, top] = [start.y[axis]!, end.y[axis]!].map(round).sort((p, q) => p - q) as [number, number];
  // A zone is never empty.
  const high = top > low ? top : low + (step ? step / 10 : Math.abs(low) * 0.1 || 1);
  const id = chart.axes[axis]?.id;
  return { along: 'y', ...(axis > 0 && id && { axis: id }), from: low, to: Number(high.toPrecision(12)) };
}

/** On a chart with two Y axes, the one on the side of the plot that a place is on. */
function axisOnSide(chart: ResolvedSeriesChart, { pixel, plot }: ChartPlace): number {
  if (chart.axes.length < 2) {
    return 0;
  }
  const horizontal = chart.config.orientation === 'horizontal';
  // On a horizontal chart, the left axis is at the bottom.
  const side = horizontal
    ? pixel[1] > plot.y + plot.height / 2
      ? 'left'
      : 'right'
    : pixel[0] < plot.x + plot.width / 2
      ? 'left'
      : 'right';
  const found = chart.axes.findIndex((axis, i) => (axis.position ?? (i === 0 ? 'left' : 'right')) === side);
  return Math.max(found, 0);
}

/** Rounds to a multiple of a step, without the float's tail, such as 0.30000000000000004. */
export function roundTo(value: number, step: number): number {
  return Number((Math.round(value / step) * step).toPrecision(12));
}

/** The highlight drawn on top at a place in the plot, as an index into the config's list, or null. */
export function highlightAt(chart: ResolvedSeriesChart, place: ChartPlace): number | null {
  if (!place.inPlot) {
    return null;
  }
  const category = chart.x.type === 'category';
  for (const item of [...chart.highlights.placed].reverse()) {
    if (item.along === 'x') {
      // On categories, a stretch covers the whole of its first and last.
      const [start, end] = category ? [item.start - 0.5, item.end + 0.5] : [item.start, item.end];
      if (start <= place.x && place.x <= end) {
        return item.index;
      }
    } else {
      const value = place.y[item.axis]!;
      if (item.low <= value && value <= item.high) {
        return item.index;
      }
    }
  }
  return null;
}
