import type {
  BarSeriesOption,
  CustomSeriesOption,
  LineSeriesOption,
  PieSeriesOption,
  ScatterSeriesOption,
} from 'echarts/charts';
import type { EChartsCoreOption } from 'echarts/core';

import { placeEndLabels } from './analyze/labels';
import type { StyledLine } from './analyze/analysis';
import type { Overlay } from './analyze/overlay';
import type { PlacedHighlight } from './highlights';
import { contrast, parseColor, readableText } from './colors';
import { verdictOf, writeRate } from './abTestWords';
import type { SeriesChartConfig, YAxisConfig } from './config';
import { placeLabels } from './distribution';
import { amountFormatter, numberFormatter } from './format';
import {
  seriesFormat,
  stageShares,
  type Point,
  type DistributionBar,
  type DistributionLine,
  type DistributionTick,
  type DrawnChart,
  type ResolvedAbTest,
  type ResolvedDistribution,
  type ResolvedFunnelChart,
  type ResolvedNumberChart,
  type ResolvedPieChart,
  type ResolvedScatterChart,
  type ResolvedSeries,
  type ResolvedSeriesChart,
  type ResolvedTreemap,
} from './resolve';
import { inset, squarify, type Box } from './squarify';
import {
  abTestColors,
  barColor,
  configColor,
  groupColors,
  lighterColor,
  seriesColors,
  sliceColors,
  stageColors,
  tileColors,
  type ChartTheme,
} from './theme';
import {
  abTestTooltipContent,
  distributionTooltipContent,
  funnelTooltipContent,
  highlightTooltipContent,
  historyTooltipContent,
  pieTooltipContent,
  scatterTooltipContent,
  tooltipContent,
  treemapTooltipContent,
} from './tooltip';

type SeriesOption = BarSeriesOption | LineSeriesOption;

const fontFamily =
  '"Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
/** Above this many bars, details such as gaps and round ends only get in the way. */
const maxDetailedBars = 1000;

/** Step 3: turns a resolved chart into ECharts options, with what analyses of its series add to it, if anything. */
export function compileChart(chart: DrawnChart, theme: ChartTheme, overlays: Overlay[] = []): EChartsCoreOption {
  switch (chart.type) {
    case 'series':
      return compileSeriesChart(chart, theme, overlays);
    case 'pie':
      return compilePie(chart, theme);
    case 'treemap':
      return compileTreemap(chart, theme);
    case 'scatter':
      return compileScatter(chart, theme);
    case 'funnel':
      return compileFunnel(chart, theme);
    case 'distribution':
      return compileDistribution(chart, theme);
  }
}

function compileSeriesChart(chart: ResolvedSeriesChart, theme: ChartTheme, overlays: Overlay[]): EChartsCoreOption {
  const { config, series } = chart;
  const horizontal = config.orientation === 'horizontal';
  const colors = seriesColors(chart, theme);
  const legend = compileLegend(config, series.map((item) => item.name), series.length > 1, theme);
  const x = compileX(chart, theme, horizontal);
  const y = chart.axes.map((axis, i) => compileY(axis, i, chart, theme, horizontal));

  const { titleHeight, legendSpace, sideSpace } = layout(config, legend.show);
  const side = config.legend?.position ?? 'top';
  // Reference lines on a horizontal chart have their labels above it, and what an analysis adds has rows of its own.
  const labelRows = horizontal ? referenceRows(chart) + overlayRows(overlays) : 0;
  const topSpace = labelRows > 0 ? 10 + labelRows * labelRow : 8;
  const tooltipOn = config.tooltip?.show ?? true;
  // The tooltip that lists the values at each X also names the highlights there.
  const axisTooltip = tooltipOn && config.tooltip?.shared !== false;
  const highlightsHover = !axisTooltip && chart.highlights.placed.some(({ label, note }) => label || note);

  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    useUTC: true,
    textStyle: { fontFamily },
    title: compileTitle(config, theme),
    legend: { ...legend, ...(side === 'top' && { top: titleHeight }) },
    grid: {
      // Measure from the outside of the axis labels and names, not from the axes.
      outerBoundsMode: 'same',
      outerBoundsContain: 'all',
      top: titleHeight + legendSpace('top') + topSpace,
      bottom: legendSpace('bottom') + (config.zoom && !horizontal ? 40 : 8),
      left: 8 + sideSpace('left'),
      right: 16 + sideSpace('right') + (config.zoom && horizontal ? 40 : 0),
    },
    tooltip: {
      // Off, highlights still explain themselves when pointed at.
      show: tooltipOn || highlightsHover,
      trigger: !tooltipOn ? 'none' : config.tooltip?.shared === false ? 'item' : 'axis',
      axisPointer: {
        type: series.some((item) => item.config.type === 'bar') && chart.x.type === 'category' ? 'shadow' : 'line',
        lineStyle: { color: theme.axisLine, type: 'solid' },
      },
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      formatter: (params: unknown) => tooltipContent(chart, colors, theme, params, overlays),
    },
    xAxis: horizontal ? y : x,
    yAxis: horizontal ? x : y,
    dataZoom: config.zoom ? compileZoom(horizontal, theme, legendSpace('bottom'), sideSpace('right')) : undefined,
    series: [
      ...compileSeries(chart, colors, theme, horizontal, overlays),
      ...compileHighlights(chart, theme, horizontal, !axisTooltip),
      ...compileReferenceLines(chart, theme, horizontal),
      ...compileOverlays(chart, overlays, colors, theme, horizontal),
    ],
  };
}

/** The settings around the plot, which some types of chart leave out. */
type Frame = Pick<SeriesChartConfig, 'title' | 'legend'>;

/** Space for the title and the legend. */
function layout(config: Frame, showLegend: boolean) {
  const side = config.legend?.position ?? 'top';
  return {
    titleHeight: config.title ? (config.title.subtitle ? 56 : 34) : 0,
    legendSpace: (position: string) => (showLegend && side === position ? (position === 'top' ? 32 : 36) : 0),
    sideSpace: (position: string) => (showLegend && side === position ? 150 : 0),
  };
}

function compileTitle({ title }: Frame, theme: ChartTheme) {
  return (
    title && {
      text: title.text,
      subtext: title.subtitle,
      left: title.align ?? 'left',
      top: 0,
      padding: 0,
      textStyle: { color: theme.text, fontSize: 16, fontWeight: 600 },
      subtextStyle: { color: theme.mutedText, fontSize: 13 },
    }
  );
}

function compileLegend(config: Frame, names: string[], showByDefault: boolean, theme: ChartTheme) {
  const { show, position = 'top' } = config.legend ?? {};
  const vertical = position === 'left' || position === 'right';
  return {
    show: show ?? showByDefault,
    type: 'scroll',
    data: names,
    orient: vertical ? 'vertical' : 'horizontal',
    ...(vertical ? { [position]: 0, top: 'middle' } : { left: 0 }),
    ...(position === 'bottom' && { bottom: 0 }),
    padding: [4, 0],
    itemWidth: 16,
    itemHeight: 10,
    textStyle: { color: theme.mutedText, ...(vertical && { width: 110, overflow: 'truncate' }) },
    pageTextStyle: { color: theme.mutedText },
    pageIconColor: theme.text,
    pageIconInactiveColor: theme.axisLine,
  };
}

function compileX({ config, x }: ResolvedSeriesChart, theme: ChartTheme, horizontal: boolean) {
  const label = {
    color: theme.mutedText,
    rotate: config.x.tickAngle ?? 0,
    hideOverlap: true,
  };
  const common = {
    name: config.x.label,
    nameLocation: 'middle',
    nameTextStyle: { color: theme.mutedText },
    axisLine: { show: true, lineStyle: { color: theme.axisLine } },
    axisTick: { show: false },
    splitLine: { show: false },
  };
  if (x.type === 'category') {
    return {
      ...common,
      type: 'category',
      data: x.labels,
      // Without this, the first row would be at the bottom.
      inverse: horizontal,
      boundaryGap: config.series.some((series) => series.type === 'bar'),
      axisLabel: { ...label, width: 180, overflow: 'truncate' },
    };
  }
  return {
    ...common,
    type: x.type === 'time' ? 'time' : 'value',
    scale: true,
    // ECharts picks readable time labels by itself, so only replace them on request.
    axisLabel: { ...label, ...((config.x.format || x.type === 'number') && { formatter: x.label }) },
  };
}

function compileY(axis: YAxisConfig, index: number, chart: ResolvedSeriesChart, theme: ChartTheme, horizontal: boolean) {
  const own = chart.series.filter((series) => series.axis === index);
  const position = axis.position ?? (index === 0 ? 'left' : 'right');
  const largest = own.reduce((max, { points }) => points.reduce((m, p) => Math.max(m, Math.abs(p.y ?? 0)), max), 0);
  // Short tick labels. The tooltip always has the full value.
  const tick = numberFormatter(
    axis.format ? (axis.format.type === 'percent' ? axis.format : { compact: largest >= 10_000, ...axis.format })
      : { type: 'number', compact: largest >= 10_000 },
  );
  return {
    type: axis.scale === 'log' ? 'log' : 'value',
    position: horizontal ? (position === 'left' ? 'bottom' : 'top') : position,
    name: axis.label,
    nameLocation: horizontal ? 'middle' : 'end',
    nameTextStyle: { color: theme.mutedText, align: horizontal ? 'center' : position === 'left' ? 'left' : 'right' },
    min: axis.min,
    max: axis.max,
    // Include zero, for lines as well as bars, so that a small change doesn't look large.
    scale: false,
    axisLabel: { color: theme.mutedText, formatter: (value: number) => tick(value), hideOverlap: true },
    axisLine: { show: false },
    axisTick: { show: false },
    // Two sets of grid lines rarely line up, so by default only the first axis has them.
    splitLine: { show: axis.gridLines ?? index === 0, lineStyle: { color: theme.gridLine, type: 'solid' } },
  };
}

function compileZoom(horizontal: boolean, theme: ChartTheme, below: number, right: number) {
  const axis = horizontal ? { yAxisIndex: 0 } : { xAxisIndex: 0 };
  return [
    { type: 'inside', ...axis, filterMode: 'none' },
    {
      type: 'slider',
      ...axis,
      filterMode: 'none',
      ...(horizontal ? { right: right + 8, width: 20 } : { bottom: below + 8, height: 20 }),
      borderColor: theme.gridLine,
      textStyle: { color: theme.mutedText },
      brushSelect: false,
      showDetail: false,
    },
  ];
}

/** White, as long as it can be read on the bar. */
function labelOnBar(bar: string): string {
  const color = parseColor(bar);
  return color && contrast(color, [255, 255, 255]) < 2 ? '#000000' : '#ffffff';
}

function compileSeries(
  chart: ResolvedSeriesChart,
  colors: string[],
  theme: ChartTheme,
  horizontal: boolean,
  overlays: Overlay[],
): SeriesOption[] {
  const slots = chart.x.type === 'category' ? chart.x.labels.length : null;
  const ends = stackEnds(chart);

  return chart.series.map((series, i): SeriesOption => {
    const { config } = series;
    const color = colors[i]!;
    const pointsByIndex = slots === null ? series.points : byCategory(series, slots);
    const labelFormat = numberFormatter(seriesFormat(chart, series));
    const stacked = config.stack !== undefined;
    const rings = overlays.find((overlay) => overlay.series === i)?.rings ?? [];
    const common = {
      name: series.name,
      ...(horizontal ? { xAxisIndex: series.axis } : { yAxisIndex: series.axis }),
      stack: config.stack,
      label: {
        show: config.labels?.show ?? false,
        position: stacked && config.type === 'bar' ? ('inside' as const) : horizontal ? ('right' as const) : ('top' as const),
        color: stacked && config.type === 'bar' ? labelOnBar(color) : theme.text,
        formatter: ({ dataIndex }: { dataIndex: number }) => {
          const text = pointsByIndex[dataIndex]?.text;
          return text == null ? '' : labelFormat(text);
        },
      },
      labelLayout: { hideOverlap: true },
      ...(rings.length > 0 && { markPoint: compileRings(rings, theme, horizontal) }),
    };
    const zero = config.missing === 'zero';
    const values = Array.from(pointsByIndex, (point) => point?.y ?? (zero ? 0 : null));
    const point = (y: number | null, j: number) => {
      if (slots !== null) {
        return y;
      }
      const x = series.points[j]!.x;
      return horizontal ? [y, x] : [x, y];
    };

    if (config.type === 'bar') {
      const detailed = values.length * chart.series.length <= maxDetailedBars;
      const radius = detailed ? (config.bar?.radius ?? 4) : 0;
      return {
        ...common,
        type: 'bar',
        barWidth: config.bar?.width,
        barMaxWidth: config.bar?.width === undefined ? (horizontal ? 24 : 40) : undefined,
        barGap: '8%',
        itemStyle: {
          color,
          // Leaves a thin gap between the parts of a stack.
          ...(stacked && detailed && { borderColor: theme.surface, borderWidth: 1 }),
        },
        data: values.map((y, j) => {
          const value = point(y, j);
          const isEnd = !stacked || ends.has(`${i}:${slots === null ? series.points[j]!.x : j}:${(y ?? 0) < 0}`);
          if (!radius || !y || !isEnd) {
            return value as number;
          }
          return { value: value as number, itemStyle: { borderRadius: roundedEnd(radius, y < 0, horizontal) } };
        }),
      };
    }

    const { curve = 'straight', width = 2, style = 'solid', points, area } = config.line ?? {};
    // A value with gaps on both sides has no line to it, so it needs a dot to be seen.
    const alone = (j: number) =>
      values[j] !== null && config.missing !== 'connect' && (values[j - 1] ?? null) === null && (values[j + 1] ?? null) === null;
    const anyAlone = points === undefined && values.some((_, j) => alone(j));
    return {
      ...common,
      type: 'line',
      color,
      lineStyle: { width, type: style, color, cap: 'round', join: 'round' },
      itemStyle: { color, borderColor: theme.surface, borderWidth: 1 },
      step: curve === 'step' ? 'end' : undefined,
      smooth: curve === 'smooth' ? 0.4 : false,
      // Keeps a smooth line from rising above or dipping below its values.
      smoothMonotone: curve === 'smooth' ? (horizontal ? 'y' : 'x') : undefined,
      symbol: 'circle',
      showSymbol: (points ?? anyAlone) || (config.labels?.show ?? false),
      showAllSymbol: true,
      symbolSize: anyAlone ? (_value: unknown, params: { dataIndex: number }) => (alone(params.dataIndex) ? 8 : 0) : 8,
      connectNulls: config.missing === 'connect',
      areaStyle: area ? { color, opacity: stacked ? 0.35 : 0.12 } : undefined,
      data: values.map(point) as LineSeriesOption['data'],
    };
  });
}

/** Arranges points by category. Those without a row in this series are undefined. */
function byCategory(series: ResolvedSeries, slots: number): (Point | undefined)[] {
  const points = new Array<Point | undefined>(slots).fill(undefined);
  for (const point of series.points) {
    points[point.x] = point;
  }
  return points;
}

/** Finds the outermost bar of each stack, since only that one gets round corners. */
function stackEnds(chart: ResolvedSeriesChart): Set<string> {
  const ends = new Map<string, string>();
  chart.series.forEach(({ config, points }, i) => {
    if (config.type !== 'bar' || config.stack === undefined) {
      return;
    }
    for (const { x, y } of points) {
      if (y) {
        // Negative bars stack downwards, separately from positive ones.
        ends.set(JSON.stringify([config.stack, x, y < 0]), `${i}:${x}:${y < 0}`);
      }
    }
  });
  return new Set(ends.values());
}

function roundedEnd(radius: number, negative: boolean, horizontal: boolean): number[] {
  if (horizontal) {
    return negative ? [radius, 0, 0, radius] : [0, radius, radius, 0];
  }
  return negative ? [0, 0, radius, radius] : [radius, radius, 0, 0];
}

/**
 * Draws each reference line with an invisible series of its own, so that the
 * axis makes room for it and hiding another series doesn't hide it.
 */
function compileReferenceLines(chart: ResolvedSeriesChart, theme: ChartTheme, horizontal: boolean): SeriesOption[] {
  return (chart.config.referenceLines ?? []).map((line) => {
    const axis = Math.max(0, chart.axes.findIndex((a) => a.id === line.axis));
    const value = numberFormatter(chart.axes[axis]!.format)(line.value);
    const first = chart.x.type === 'category' ? 0 : (chart.series.flatMap((s) => s.points)[0]?.x ?? 0);
    return {
      type: 'line',
      ...(horizontal ? { xAxisIndex: axis } : { yAxisIndex: axis }),
      data: [horizontal ? [line.value, first] : [first, line.value]],
      silent: true,
      symbol: 'none',
      lineStyle: { opacity: 0 },
      tooltip: { show: false },
      markLine: {
        silent: true,
        symbol: 'none',
        data: [horizontal ? { xAxis: line.value } : { yAxis: line.value }],
        lineStyle: { color: line.color ? configColor(line.color, theme) : theme.mutedText, width: 1.5, type: [6, 4] },
        label: {
          position: horizontal ? 'start' : 'insideEndTop',
          color: theme.text,
          formatter: () => (line.label ? `${line.label}: ${value}` : value),
        },
      },
    };
  });
}

/** The plot's place on the canvas, as a custom series is given it. */
export interface Plot {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the pointer is on a chart that ECharts draws, as EChart.tsx reads it. */
export interface RawPointer {
  /** In pixels, from the chart's top left. */
  pixel: [number, number];
  /** On the page, to place a box beside it. */
  client: [number, number];
  plot: Plot | null;
  /** The value on each of ECharts' X and Y axes, in order, at the nearest point in the plot. */
  xAxes: number[];
  yAxes: number[];
  /** What each axis shows, from one end of the plot to the other. */
  xRanges: ([number, number] | null)[];
  yRanges: ([number, number] | null)[];
}

/** Where the pointer is on a series chart, in the chart's own terms. */
export interface ChartPlace {
  pixel: [number, number];
  client: [number, number];
  plot: Plot;
  inPlot: boolean;
  /** On a category axis, the index of the category. Otherwise, the X value. */
  x: number;
  /** The value on each of the chart's Y axes. */
  y: number[];
  /** The step between each Y axis's labels, or null on a log scale. */
  ySteps: (number | null)[];
}

/** Reads where the pointer is on a series chart, which on a horizontal one has its axes swapped. */
export function placeOnChart(chart: ResolvedSeriesChart, raw: RawPointer): ChartPlace | null {
  const { plot, pixel } = raw;
  const horizontal = chart.config.orientation === 'horizontal';
  const [xs, ys, ranges] = horizontal ? [raw.yAxes, raw.xAxes, raw.xRanges] : [raw.xAxes, raw.yAxes, raw.yRanges];
  const x = xs[0];
  if (!plot || x === undefined || !Number.isFinite(x)) {
    return null;
  }
  const [px, py] = pixel;
  return {
    pixel,
    client: raw.client,
    plot,
    inPlot: px >= plot.x && px <= plot.x + plot.width && py >= plot.y && py <= plot.y + plot.height,
    x: chart.x.type === 'category' ? Math.round(x) : x,
    y: chart.axes.map((_, i) => ys[i] ?? Number.NaN),
    ySteps: chart.axes.map((axis, i) => {
      const range = ranges[i];
      return axis.scale === 'log' || !range ? null : labelStep(Math.abs(range[1] - range[0]));
    }),
  };
}

/**
 * The step between a value axis's labels, as ECharts picks it: about a fifth of
 * its range, rounded to 1, 2, 3, or 5 times a power of ten.
 */
export function labelStep(range: number): number | null {
  if (!(range > 0) || !Number.isFinite(range)) {
    return null;
  }
  const rough = range / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const f = rough / power;
  return (f < 1.5 ? 1 : f < 2.5 ? 2 : f < 4 ? 3 : f < 7 ? 5 : 10) * power;
}

/** What a custom series is given to place its shapes with. */
type RenderApi = Parameters<Extract<NonNullable<CustomSeriesOption['renderItem']>, (...args: never[]) => unknown>>[1];

/** Below this many pixels, a highlight is widened, so that one value's highlight can be seen. */
const thinnest = 6;

/**
 * Draws each highlight as a band behind the values, and its label over them, as
 * custom series of their own. A zone's series has points at both its ends, so
 * that its axis makes room for it, as for a reference line. A stretch's points
 * stay within the data, so it never widens the X axis.
 */
function compileHighlights(chart: ResolvedSeriesChart, theme: ChartTheme, horizontal: boolean, hover: boolean): CustomSeriesOption[] {
  const { placed } = chart.highlights;
  if (placed.length === 0) {
    return [];
  }
  const category = chart.x.type === 'category';
  const xs = chart.series.flatMap((series) => series.points.map((point) => point.x));
  const [xMin, xMax] = [Math.min(...xs), Math.max(...xs)];
  const anyX = category ? 0 : xMin;
  const firstAxis = chart.series[0]?.axis ?? 0;
  const anyY =
    chart.series.filter((series) => series.axis === firstAxis).flatMap((series) => series.points).find((point) => point.y !== null)
      ?.y ?? 0;
  const at = (x: number, y: number) => (horizontal ? [y, x] : [x, y]);

  /** Where a highlight is on the canvas, before clipping. */
  const boxOf = (item: PlacedHighlight, api: RenderApi, plot: Plot): Plot => {
    let low: number, high: number;
    const k = item.along === 'x' ? (horizontal ? 1 : 0) : horizontal ? 0 : 1;
    if (item.along === 'x') {
      const [a, b] = [api.coord(at(item.start, anyY))[k]!, api.coord(at(item.end, anyY))[k]!];
      const half = category ? (api.size!(horizontal ? [0, 1] : [1, 0]) as number[])[k]! / 2 : 0;
      [low, high] = [Math.min(a, b) - half, Math.max(a, b) + half];
    } else {
      const [a, b] = [api.coord(at(anyX, item.low))[k]!, api.coord(at(anyX, item.high))[k]!];
      [low, high] = [Math.min(a, b), Math.max(a, b)];
    }
    if (high - low < thinnest) {
      const middle = (low + high) / 2;
      [low, high] = [middle - thinnest / 2, middle + thinnest / 2];
    }
    // A stretch on a vertical chart, or a zone on a horizontal one, is a column across the plot.
    return k === 0 ? { x: low, y: plot.y, width: high - low, height: plot.height } : { x: plot.x, y: low, width: plot.width, height: high - low };
  };
  const isColumn = (item: PlacedHighlight) => (item.along === 'x') !== horizontal;

  return placed.flatMap((item): CustomSeriesOption[] => {
    const color = item.config.color ? configColor(item.config.color, theme) : theme.mutedText;
    const explains = hover && Boolean(item.label || item.note);
    const common = {
      type: 'custom' as const,
      name: `highlight:${item.index}`,
      clip: true,
      silent: !explains,
      tooltip: explains ? { show: true, trigger: 'item' as const, formatter: () => highlightTooltipContent(item, color, theme) } : { show: false },
      ...(item.along === 'y' && (horizontal ? { xAxisIndex: item.axis } : { yAxisIndex: item.axis })),
      ...(item.along === 'x'
        ? {
            dimensions: ['from', 'to', 'y'],
            encode: horizontal ? { y: [0, 1], x: 2 } : { x: [0, 1], y: 2 },
            data: [category ? [item.start, item.end, anyY] : [Math.max(item.start, xMin), Math.min(item.end, xMax), anyY]],
          }
        : {
            dimensions: ['x', 'low', 'high'],
            encode: horizontal ? { y: 0, x: [1, 2] } : { x: 0, y: [1, 2] },
            data: [[anyX, item.low, item.high]],
          }),
    };
    const band: CustomSeriesOption = {
      ...common,
      z: 1,
      renderItem: (params, api) => {
        const plot = params.coordSys as unknown as Plot;
        const box = boxOf(item, api, plot);
        const edges = isColumn(item)
          ? [box.x, box.x + box.width].map((x) => ({ x1: x, y1: box.y, x2: x, y2: box.y + box.height }))
          : [box.y, box.y + box.height].map((y) => ({ x1: box.x, y1: y, x2: box.x + box.width, y2: y }));
        return {
          type: 'group',
          children: [
            { type: 'rect', shape: box, style: { fill: color, opacity: 0.14 } },
            ...edges.map((shape) => ({ type: 'line' as const, shape, style: { stroke: color, opacity: 0.6, lineWidth: 1 } })),
          ],
        };
      },
    };
    if (!item.showLabel || !item.label) {
      return [band];
    }
    const label: CustomSeriesOption = {
      ...common,
      z: 5,
      renderItem: (params, api) => {
        const plot = params.coordSys as unknown as Plot;
        const box = boxOf(item, api, plot);
        let x: number, y: number, width: number;
        if (isColumn(item)) {
          // At the top. A label wider than its band runs on, up to the next band or the plot's edge.
          const left = Math.max(box.x, plot.x);
          const right = Math.max(
            Math.min(box.x + box.width, plot.x + plot.width),
            Math.min(
              plot.x + plot.width,
              ...placed
                .filter((other) => other !== item && isColumn(other))
                .map((other) => boxOf(other, api, plot).x)
                .filter((x) => x > box.x),
            ),
          );
          if (left >= right) {
            return null;
          }
          [x, y, width] = [left + 4, plot.y + 4, right - left - 8];
        } else {
          const [top, bottom] = [Math.max(box.y, plot.y), Math.min(box.y + box.height, plot.y + plot.height)];
          [x, width] = [plot.x + 4, plot.width - 8];
          // A zone too thin for its label has it just above.
          y = bottom - top >= labelHeight + 4 ? top + 3 : top - labelHeight - 2;
          if (bottom <= top || y < plot.y) {
            return null;
          }
        }
        if (width < 24) {
          return null;
        }
        return {
          type: 'text',
          style: {
            text: item.label,
            x,
            y,
            width,
            overflow: 'truncate',
            ellipsis: '…',
            fill: theme.text,
            font: `600 12px ${fontFamily}`,
            verticalAlign: 'top',
            // A halo keeps it readable over lines and bars.
            stroke: theme.surface,
            lineWidth: 3,
          },
        };
      },
    };
    return [band, label];
  });
}

/** How tall a highlight's label is, with its padding. */
const labelHeight = 18;

/** Rings around values, as marks of their series, so that each goes with its own bar where there are several. */
function compileRings(rings: Overlay['rings'], theme: ChartTheme, horizontal: boolean): BarSeriesOption['markPoint'] {
  return {
    silent: true,
    symbol: 'circle',
    label: { show: false },
    symbolSize: 13,
    itemStyle: { color: 'transparent', borderColor: theme.text, borderWidth: 1.5 },
    data: rings.map(({ x, y }) => ({ name: '', coord: horizontal ? [y, x] : [x, y] })),
  };
}

/** How many rows the labels of reference lines take above a horizontal chart. */
const referenceRows = ({ config }: ResolvedSeriesChart) => (config.referenceLines?.length ? 1 : 0);
/** The same for analyses. Two are enough for a few labels, and leave the values their room. */
const overlayRows = (overlays: Overlay[]) => {
  const lines = overlays.reduce((sum, overlay) => sum + overlay.lines.length, 0);
  return lines > 4 ? 3 : Math.min(lines, 2);
};

/** The dashes of a line from Analyze. A dot is a very short dash with round ends. */
const overlayDashes = { solid: undefined, dashed: [6, 5], dotted: [0.5, 5] };
const overlayWidth = 2.5;

interface LineLook {
  color: string;
  dash: number[] | undefined;
}

/** How each line about a series looks: in the series' color but a little lighter, and dotted, unless it's set. */
function overlayLook({ styles }: Overlay, own: string, theme: ChartTheme) {
  return (line: StyledLine): LineLook => {
    const { color, style = 'dotted' } = styles[line] ?? {};
    return { color: color ? configColor(color, theme) : lighterColor(own, theme), dash: overlayDashes[style] };
  };
}

/**
 * What analyses add: ranges behind the values, and lines over them, in the color
 * of the series that each is about. They have their series' name, so hiding that
 * in the legend hides them too.
 */
function compileOverlays(
  chart: ResolvedSeriesChart,
  overlays: Overlay[],
  colors: string[],
  theme: ChartTheme,
  horizontal: boolean,
): (SeriesOption | CustomSeriesOption)[] {
  const at = (x: number, y: number) => (horizontal ? [y, x] : [x, y]);
  // Lines over bars of nearly their own color need something between them to be seen.
  const overBars = chart.series.some(({ config }) => config.type === 'bar');
  const rows = { own: overlayRows(overlays), below: referenceRows(chart) };
  // Where each analysis has its lines, by its series, as last drawn.
  const placed = new Map<number, PlacedMarks>();
  const marked = overlays.filter(({ trend, lines }) => trend || lines.length > 0).map(({ series }) => series);

  return overlays.flatMap((overlay) => {
    const { series: index, band, trend, lines } = overlay;
    const { name, axis } = chart.series[index]!;
    const look = overlayLook(overlay, colors[index]!, theme);
    const common = {
      name,
      ...(horizontal ? { xAxisIndex: axis } : { yAxisIndex: axis }),
      silent: true,
      tooltip: { show: false },
    };
    const added: (SeriesOption | CustomSeriesOption)[] = [];

    if (band.length > 1) {
      added.push({
        ...common,
        type: 'custom',
        z: 1,
        clip: true,
        dimensions: ['x', 'low', 'high'],
        encode: horizontal ? { y: 0, x: [1, 2] } : { x: 0, y: [1, 2] },
        data: band.map(({ x, low, high }) => [x, low, high]),
        // One shape for all of it, since separate ones would show seams.
        renderItem: ({ dataIndex }, api) =>
          dataIndex > 0
            ? null
            : {
                type: 'polygon',
                shape: {
                  points: [
                    ...band.map(({ x, high }) => api.coord(at(x, high))),
                    ...band.toReversed().map(({ x, low }) => api.coord(at(x, low))),
                  ],
                },
                style: { fill: colors[index]!, opacity: 0.16 },
              },
      });
    }
    if (trend) {
      const line = {
        ...common,
        type: 'line' as const,
        z: 4,
        data: trend.points.map(({ x, y }) => at(x, y)),
        symbol: 'none',
      };
      const { color, dash } = look('trend');
      if (overBars) {
        // Its own depth, since ECharts may draw what's at the same one in another order after the chart changes.
        added.push({ ...line, z: 3.5, lineStyle: { color: theme.surface, width: overlayWidth + haloWidth, cap: 'round' } });
      }
      added.push({ ...line, lineStyle: { color, type: dash ?? 'solid', width: overlayWidth, cap: 'round' } });
    }
    if (trend || lines.length > 0) {
      const write = amountFormatter(chart.axes[axis]!.format);
      // With lines on several series, each label says whose it is.
      const whose = overlays.length > 1 ? `${shorten(name)} · ` : '';
      // Any point of the series will do, since each line crosses the whole plot.
      const anyX = trend?.points[0]?.x ?? chart.series[index]!.points[0]?.x ?? 0;
      const anyY = lines[0]?.value ?? trend!.points[0]!.y;
      added.push({
        ...common,
        type: 'custom',
        z: 5,
        animation: false,
        data: [at(anyX, anyY)],
        renderItem: (params, api) => {
          const place = ({ x, y }: { x: number; y: number }) => api.coord(at(x, y)) as [number, number];
          placed.set(index, {
            lines: lines.map(({ kind, label, value }) => ({
              kind,
              text: `${whose}${label}: ${write(value)}`,
              along: place({ x: anyX, y: value })[horizontal ? 0 : 1],
              look: look(kind === 'percentile' ? 'percentiles' : kind),
            })),
            trend: trend && {
              text: `${whose}${trend.label}`,
              end: place(trend.points.at(-1)!),
              before: place(trend.points.at(-2)!),
            },
          });
          // The last one draws them all, since only then are all the places known that keep
          // their labels apart. Those hidden in the legend aren't drawn, so they don't count.
          const showing = api.currentSeriesIndices();
          const all = marked.filter((series) => showing.includes(series));
          if (all.at(-1) !== index) {
            return null;
          }
          const marks = all.flatMap((series) => placed.get(series) ?? []);
          const plot = params.coordSys as unknown as Plot;
          const halo = overBars ? theme.surface : null;
          return {
            type: 'group',
            silent: true,
            children: horizontal ? linesDown(marks, plot, rows, halo, theme) : linesAcross(marks, plot, halo, theme),
          };
        },
      });
    }
    return added;
  });
}

/** How much wider than its line the edge around it is, both sides together. */
const haloWidth = 3;

/** A series' name, short enough to begin a label. */
const shorten = (name: string) => (name.length > 20 ? `${name.slice(0, 19).trimEnd()}…` : name);

/** What an analysis draws on top, in pixels: level lines with their labels, and the trend's label. */
interface PlacedMarks {
  lines: { kind: Overlay['lines'][number]['kind']; text: string; along: number; look: LineLook }[];
  trend: { text: string; end: [number, number]; before: [number, number] } | null;
}

/** All level lines within reach. An axis with fixed ends may not reach a line. Those whose labels matter most come first. */
const levelLines = (marks: PlacedMarks[], from: number, size: number) =>
  (['average', 'median', 'percentile'] as const)
    .flatMap((kind) => marks.flatMap(({ lines }) => lines.filter((line) => line.kind === kind)))
    .filter(({ along }) => along >= from - 1 && along <= from + size + 1);

/** A level line, with an edge around it over bars. */
const levelLine = ({ color, dash }: LineLook, shape: { x1: number; x2: number; y1: number; y2: number }, halo: string | null) => [
  ...(halo ? [{ type: 'line' as const, shape, style: { stroke: halo, lineWidth: overlayWidth + haloWidth } }] : []),
  { type: 'line' as const, shape, style: { stroke: color, lineWidth: overlayWidth, lineDash: dash, lineCap: 'round' as const } },
];

/** A line's label, readable over the values and the other lines. */
const lineLabel = (text: string, x: number, y: number, align: 'left' | 'right', theme: ChartTheme) => ({
  type: 'text' as const,
  style: {
    text,
    x,
    y: y + 1,
    align,
    fill: theme.text,
    fontSize: smallText,
    fontFamily,
    backgroundColor: theme.surface,
    padding: [2, 4],
    borderRadius: 4,
  },
});

/** On a vertical chart, level lines run across, with their labels at the ends. */
function linesAcross(marks: PlacedMarks[], plot: Plot, halo: string | null, theme: ChartTheme) {
  const shown = levelLines(marks, plot.y, plot.height);
  const labels = [
    ...marks.flatMap(({ trend }) => {
      if (!trend) {
        return [];
      }
      const { text, end: [x, y], before: [, before] } = trend;
      // On the side that the line doesn't come from.
      return { text, x: Math.min(x, plot.x + plot.width), top: before < y ? y + 3 : y - labelRow - 3 };
    }),
    ...shown.map(({ text, along }) => ({ text, x: plot.x + plot.width, top: along - labelRow - 1 })),
  ];
  const places = placeEndLabels(
    labels.map(({ text, top }) => ({ top: top - plot.y, width: smallWidth(text) + 8 })),
    plot,
    labelRow,
  );
  return [
    ...shown.flatMap(({ look, along: y }) => levelLine(look, { x1: plot.x, x2: plot.x + plot.width, y1: y, y2: y }, halo)),
    ...labels.flatMap(({ text, x }, i) => {
      const found = places[i];
      if (!found) {
        return [];
      }
      const { side, top } = found;
      // Never past the start of a narrow plot.
      const right = Math.max(x, plot.x + smallWidth(text) + 8);
      return [lineLabel(text, side === 'right' ? right : plot.x + 4, plot.y + top, side, theme)];
    }),
  ];
}

/** On a horizontal chart, level lines run down, with their labels in rows above it, over any others there. */
function linesDown(marks: PlacedMarks[], plot: Plot, rows: { own: number; below: number }, halo: string | null, theme: ChartTheme) {
  const shown = levelLines(marks, plot.x, plot.width);
  const labels = placeLabels(shown.map(({ text, along }) => ({ at: along - plot.x, width: smallWidth(text) + 8 })), plot.width, rows.own);
  const bottom = plot.y + plot.height;
  const lines = shown.flatMap(({ look, text, along: x }, i) => {
    const label = labels[i];
    const top = label ? plot.y - 4 - (label.row + rows.below) * labelRow : plot.y;
    return [
      ...levelLine(look, { x1: x, x2: x, y1: top, y2: bottom }, halo),
      ...(label ? [lineLabel(text, plot.x + label.left, top - labelRow, 'left', theme)] : []),
    ];
  });
  const taken: { from: number; to: number; top: number }[] = [];
  const trends = marks.flatMap(({ trend }) => {
    if (!trend) {
      return [];
    }
    const { text, end: [x, y] } = trend;
    const width = smallWidth(text) + 8;
    const right = x + 6 + width <= plot.x + plot.width;
    const from = right ? x + 6 : x - 6 - width;
    let top = Math.min(y - labelRow / 2, bottom - labelRow);
    // Trend lines all end at the last value, so their labels move up from each other.
    while (taken.some((other) => Math.abs(other.top - top) < labelRow && from < other.to && other.from < from + width)) {
      top -= labelRow;
    }
    taken.push({ from, to: from + width, top });
    return [lineLabel(text, right ? from : from + width, top, right ? 'left' : 'right', theme)];
  });
  return [...lines, ...trends];
}

function compilePie(chart: ResolvedPieChart, theme: ChartTheme): EChartsCoreOption {
  const { config, slices, total } = chart;
  const colors = sliceColors(chart, theme);
  const { show: showLabels = true, content = 'name-percent' } = config.labels ?? {};
  // Labels that name the slices make a legend unnecessary.
  const legend = compileLegend(config, slices.map((slice) => slice.name), !showLabels || !content.startsWith('name'), theme);
  const { titleHeight, legendSpace, sideSpace } = layout(config, legend.show);
  const side = config.legend?.position ?? 'top';
  const value = numberFormatter(config.value.format);
  const percent = numberFormatter({ type: 'percent', decimals: 1 });
  const label = (index: number) => {
    const slice = slices[index]!;
    const parts = { name: slice.name, value: value(slice.text), percent: percent(slice.value / total) };
    return content
      .split('-')
      .map((part) => parts[part as keyof typeof parts])
      .join(': ');
  };

  const pie: PieSeriesOption = {
    type: 'pie',
    top: titleHeight + legendSpace('top') + 8,
    bottom: legendSpace('bottom') + 8,
    left: sideSpace('left'),
    right: sideSpace('right'),
    radius: config.donut ? ['42%', '70%'] : [0, '70%'],
    startAngle: 90,
    clockwise: true,
    avoidLabelOverlap: true,
    // A thin gap between slices keeps neighbors apart.
    itemStyle: { borderColor: theme.surface, borderWidth: 2, borderRadius: config.donut ? 4 : 0 },
    label: {
      show: showLabels,
      color: theme.text,
      formatter: ({ dataIndex }: { dataIndex: number }) => label(dataIndex),
      // Labels line up at the sides, and are shortened to the room there, so a
      // small chart never cuts them off. The tooltip has the full text.
      alignTo: 'edge',
      edgeDistance: 8,
      width: 160,
      overflow: 'truncate',
    },
    labelLine: { lineStyle: { color: theme.axisLine } },
    emphasis: { scale: true, scaleSize: 4 },
    data: slices.map((slice, i) => ({ name: slice.name, value: slice.value, itemStyle: { color: colors[i] } })),
  };
  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    textStyle: { fontFamily },
    title: compileTitle(config, theme),
    legend: { ...legend, ...(side === 'top' && { top: titleHeight }) },
    tooltip: {
      show: config.tooltip?.show ?? true,
      trigger: 'item',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      formatter: (params: unknown) => pieTooltipContent(chart, colors, theme, params),
    },
    series: [pie],
    // A narrow chart has a smaller pie, which leaves its labels room at the sides.
    ...(showLabels && {
      media: [
        {
          query: { maxWidth: 480 },
          option: { series: [{ radius: config.donut ? ['30%', '50%'] : [0, '50%'] }] },
        },
      ],
    }),
  };
}

/** The room a label needs on a tile, in pixels. */
const labelLine = 16;
const labelPadding = 6;
/** Enough for a couple of letters and an ellipsis. */
const shortestLabel = 30;
/** A generous width for a digit, so that a value which seems to fit does. */
const digitWidth = 7.5;

/**
 * Glint lays the tiles out itself, as a custom series for each group. ECharts'
 * own treemap leaves out tiny tiles, has no legend, and cuts numbers short
 * without a sign of it.
 */
function compileTreemap(chart: ResolvedTreemap, theme: ChartTheme): EChartsCoreOption {
  const { config, groups, total } = chart;
  const grouped = config.groupBy !== undefined;
  const colors = tileColors(chart, theme);
  const legend = compileLegend(config, grouped ? groups.map((group) => group.name) : [], grouped, theme);
  const { titleHeight, legendSpace, sideSpace } = layout(config, legend.show);
  const side = config.legend?.position ?? 'top';
  const { show: showLabels = true, content = 'name-value' } = config.labels ?? {};
  const value = numberFormatter(config.value.format);
  const percent = numberFormatter({ type: 'percent', decimals: 1 });

  // Every tile's place, worked out again only when the chart's size changes.
  let laidOut: { size: string; boxes: Box[][] } | null = null;
  const boxesFor = (width: number, height: number): Box[][] => {
    const size = `${width}x${height}`;
    if (laidOut?.size !== size) {
      const top = titleHeight + legendSpace('top') + 8;
      const left = sideSpace('left');
      const areas = squarify(
        groups.map((group) => group.total),
        {
          x: left,
          y: top,
          width: Math.max(0, width - left - sideSpace('right')),
          height: Math.max(0, height - top - legendSpace('bottom') - 8),
        },
      );
      const boxes = groups.map((group, i) =>
        squarify(
          group.tiles.map((tile) => tile.value),
          // Groups are a little further apart than tiles.
          grouped ? inset(areas[i]!, 0.5) : areas[i]!,
        ).map((box) => inset(box, 0.5)),
      );
      laidOut = { size, boxes };
    }
    return laidOut.boxes;
  };

  const series = groups.map((group, i): CustomSeriesOption => {
    const color = colors[i]!;
    const parsed = parseColor(color);
    const textColor = parsed ? readableText(parsed) : '#ffffff';
    return {
      type: 'custom',
      name: group.name,
      coordinateSystem: 'none',
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- what was here before the rule, unchanged
      itemStyle: { color },
      data: group.tiles.map((tile) => tile.value),
      renderItem: ({ dataIndex }, api) => {
        const box = boxesFor(api.getWidth(), api.getHeight())[i]![dataIndex]!;
        const tile = group.tiles[dataIndex]!;
        const lines = showLabels
          ? tileLabel(
              tile.name,
              { name: null, 'name-value': value(tile.text), 'name-percent': percent(tile.value / total) }[content],
              box,
            )
          : [];
        return {
          type: 'group',
          children: [
            { type: 'rect', shape: box, style: { fill: color }, emphasis: { style: { opacity: 0.85 } } },
            ...lines.map((text, line) => ({
              type: 'text' as const,
              style: {
                text,
                x: box.x + labelPadding,
                y: box.y + labelPadding + line * labelLine,
                width: box.width - 2 * labelPadding,
                overflow: 'truncate' as const,
                ellipsis: '…',
                fill: textColor,
                fontSize: 12,
                fontFamily,
              },
            })),
          ],
        };
      },
    };
  });

  return {
    textStyle: { fontFamily },
    title: compileTitle(config, theme),
    // Hiding a group would leave percentages that don't match what's shown.
    legend: { ...legend, selectedMode: false, ...(side === 'top' && { top: titleHeight }) },
    tooltip: {
      show: config.tooltip?.show ?? true,
      trigger: 'item',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      formatter: (params: unknown) => treemapTooltipContent(chart, colors, theme, params),
    },
    series,
  };
}

/**
 * The lines of a tile's label that fit it. A long name is shortened with an
 * ellipsis, but a value is whole or left out, since part of a number looks like
 * another number.
 */
export function tileLabel(name: string, value: string | null, box: Box): string[] {
  const width = box.width - 2 * labelPadding;
  const height = box.height - 2 * labelPadding;
  if (height < labelLine - 2 || width < Math.min(shortestLabel, name.length * digitWidth)) {
    return [];
  }
  const fits = value !== null && height >= 2 * labelLine - 2 && width >= value.length * digitWidth;
  return fits ? [name, value] : [name];
}

function compileFunnel(chart: ResolvedFunnelChart, theme: ChartTheme): EChartsCoreOption {
  const { config, stages, largest } = chart;
  const colors = stageColors(chart, theme);
  const { show: showLabels = true, percent = 'first' } = config.labels ?? {};
  const { titleHeight } = layout(config, false);
  const value = numberFormatter(config.value.format);
  const share = numberFormatter({ type: 'percent', decimals: 1 });
  const label = (index: number) => {
    const stage = stages[index]!;
    const text = stage.text === null ? 'No value' : value(stage.text);
    const part = percent === 'none' ? null : stageShares(chart, index)[percent];
    return part === null ? text : `${text} (${share(part)})`;
  };
  const top = largest || 1;

  // Each stage is a bar as wide as its own value, centered by an unseen bar
  // before it. Glint never reorders, caps, or tapers stages to look more like
  // a funnel, so a stage with more than the one before is wider.
  const spacer: BarSeriesOption = {
    type: 'bar',
    stack: 'funnel',
    silent: true,
    tooltip: { show: false },
    itemStyle: { color: 'transparent' },
    emphasis: { disabled: true },
    data: stages.map((stage) => (top - (stage.value ?? 0)) / 2),
  };
  const bars: BarSeriesOption = {
    type: 'bar',
    stack: 'funnel',
    barCategoryGap: '16%',
    itemStyle: { borderRadius: 4 },
    label: {
      show: showLabels,
      position: 'right',
      color: theme.text,
      formatter: ({ dataIndex }: { dataIndex: number }) => label(dataIndex),
    },
    data: stages.map((stage, i) => ({ value: stage.value ?? 0, itemStyle: { color: colors[i] } })),
  };
  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    textStyle: { fontFamily },
    title: compileTitle(config, theme),
    grid: {
      outerBoundsMode: 'same',
      outerBoundsContain: 'all',
      top: titleHeight + 8,
      bottom: 8,
      left: 8,
      // Room for the label beside the widest stage.
      right: showLabels ? 140 : 16,
    },
    xAxis: { type: 'value', show: false, min: 0, max: top },
    yAxis: {
      type: 'category',
      // The first stage is at the top.
      inverse: true,
      data: stages.map((stage) => stage.name),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: theme.text, width: 160, overflow: 'truncate' },
    },
    tooltip: {
      show: config.tooltip?.show ?? true,
      trigger: 'item',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      formatter: (params: unknown) => funnelTooltipContent(chart, colors, theme, params),
    },
    series: [spacer, bars],
  };
}

/**
 * A number chart's history as a sparkline: a thin line with no axes or grid,
 * whose height follows its values rather than zero, and a dot at the latest.
 * Pointing at it shows each value.
 */
export function compileSparkline(chart: ResolvedNumberChart, theme: ChartTheme): EChartsCoreOption {
  const { points, time } = chart.history!;
  const own = chart.config.history?.color;
  const color = own ? configColor(own, theme) : theme.palette[0]!;
  const latest = points.at(-1)!;
  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    textStyle: { fontFamily },
    // Room for the dots, which would be cut off at the edges.
    grid: { top: 5, bottom: 5, left: 5, right: 5 },
    tooltip: {
      show: true,
      trigger: 'axis',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      axisPointer: { type: 'line', lineStyle: { color: theme.axisLine } },
      formatter: (params: unknown) => historyTooltipContent(chart, theme, params),
    },
    xAxis: { type: time ? 'time' : 'value', show: false, min: 'dataMin', max: 'dataMax' },
    yAxis: { type: 'value', show: false, scale: true },
    series: [
      {
        type: 'line',
        data: points.map(({ x, y }) => [x, y]),
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 7,
        connectNulls: false,
        lineStyle: { color, width: 2 },
        itemStyle: { color, borderColor: theme.surface, borderWidth: 2 },
        emphasis: { disabled: true },
      } satisfies LineSeriesOption,
      {
        type: 'scatter',
        silent: true,
        tooltip: { show: false },
        data: latest.y === null ? [] : [[latest.x, latest.y]],
        symbolSize: 7,
        itemStyle: { color, borderColor: theme.surface, borderWidth: 2 },
      } satisfies ScatterSeriesOption,
    ],
  };
}

/** The size of the text under the bars and on the lines, and about how wide its characters are. */
const smallText = 12;
const smallCharacter = 6.8;
const smallWidth = (text: string) => Math.ceil(text.length * smallCharacter);
/** The height of a row of labels above the bars. */
const labelRow = 18;

function compileDistribution(chart: ResolvedDistribution, theme: ChartTheme): EChartsCoreOption {
  const { config, bars, slots, ticks, lines } = chart;
  const color = barColor(chart, theme);
  const byCount = config.measure === 'count';
  const measure = (bar: DistributionBar) => (byCount ? bar.count : bar.share);
  const largest = Math.max(...bars.map(measure));
  const tick = numberFormatter(byCount ? { type: 'number', compact: largest >= 10_000 } : { type: 'percent' });
  const label = numberFormatter(byCount ? undefined : { type: 'percent', decimals: 1 });
  const { titleHeight } = layout(config, false);
  // Two rows are enough for most labels, and leave the bars their room.
  const rows = Math.min(lines.length, 2);

  const heights = Array.from({ length: slots }, (): number | null => null);
  for (const bar of bars) {
    heights[bar.slot] = measure(bar);
  }
  const series: SeriesOption[] = [
    {
      type: 'bar',
      // Bins touch, since where one ends the next one starts. Texts stand apart.
      barCategoryGap: ticks === null ? '24%' : slots > 60 ? '0%' : '6%',
      barMaxWidth: ticks === null ? 120 : undefined,
      itemStyle: { color, borderRadius: slots > 60 ? 0 : [3, 3, 0, 0] },
      label: {
        show: config.labels?.show ?? false,
        position: 'top',
        color: theme.text,
        formatter: ({ dataIndex }: { dataIndex: number }) => (heights[dataIndex] ? label(heights[dataIndex]) : ''),
      },
      labelLayout: { hideOverlap: true },
      data: heights,
    },
  ];
  if (ticks !== null) {
    series.push(compileMarks(ticks, lines, slots, rows, theme) as unknown as SeriesOption);
  }

  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    textStyle: { fontFamily },
    title: compileTitle(config, theme),
    grid: {
      outerBoundsMode: 'same',
      outerBoundsContain: 'all',
      top: titleHeight + rows * labelRow + 8 + (config.labels?.show ? 12 : 0),
      // The text under the bars is drawn with the lines, so ECharts leaves no room for it.
      bottom: 8 + (ticks !== null && !config.values.label ? 20 : 0),
      left: 8,
      right: 16,
    },
    tooltip: {
      show: config.tooltip?.show ?? true,
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      formatter: (params: unknown) => distributionTooltipContent(chart, color, theme, params),
    },
    xAxis: {
      type: 'category',
      data: ticks === null ? bars.map((bar) => bar.name) : heights.map((_, i) => String(i)),
      name: config.values.label,
      nameLocation: 'middle',
      nameGap: 28,
      nameTextStyle: { color: theme.mutedText },
      axisLabel: { show: ticks === null, color: theme.mutedText, hideOverlap: true, width: 140, overflow: 'truncate' },
      axisLine: { lineStyle: { color: theme.axisLine } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      min: 0,
      // Counts are whole, so there's nothing between 1 and 2.
      minInterval: byCount ? 1 : undefined,
      axisLabel: { color: theme.mutedText, formatter: (value: number) => tick(value), hideOverlap: true },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: theme.gridLine, type: 'solid' } },
    },
    series,
  };
}

/** The dashes of each kind of line, so they differ without color. */
const lineDashes = { median: undefined, percentile: [5, 4], average: [2, 3] };

/**
 * Draws what goes with a distribution's bars: the numbers under them, and the
 * lines through them with their labels. It's one custom series, because what
 * fits depends on the chart's size.
 */
function compileMarks(
  ticks: DistributionTick[],
  lines: DistributionLine[],
  slots: number,
  rows: number,
  theme: ChartTheme,
): CustomSeriesOption {
  // The median keeps its label if only one fits.
  const byImportance = [...lines].sort((a, b) => Number(b.kind === 'median') - Number(a.kind === 'median'));
  return {
    type: 'custom',
    silent: true,
    animation: false,
    z: 5,
    data: [[0, 0]],
    renderItem: (params) => {
      const { x, y, width, height } = params.coordSys as unknown as Box;
      const at = (place: number) => (place / slots) * width;
      const labels = placeLabels(
        byImportance.map((line) => ({ at: at(line.at), width: smallWidth(`${line.name} ${line.value}`) })),
        width,
        rows,
      );
      return {
        type: 'group',
        silent: true,
        children: [
          ...shownTicks(ticks, width / slots).map(({ text, at: place }) => ({
            type: 'text' as const,
            style: {
              text,
              x: x + at(place),
              y: y + height + 8,
              fill: theme.mutedText,
              fontSize: smallText,
              fontFamily,
              align: 'center' as const,
            },
          })),
          ...byImportance.flatMap((line, i) => {
            const label = labels[i];
            const across = Math.round(x + at(line.at));
            const top = y - 4 - (label ? label.row * labelRow : -4);
            const shape = { x1: across, x2: across, y1: top, y2: y + height };
            return [
              {
                type: 'line' as const,
                shape,
                style: { stroke: theme.text, lineWidth: line.kind === 'median' ? 2 : 1.5, lineDash: lineDashes[line.kind] },
              },
              ...(label
                ? [
                    {
                      type: 'text' as const,
                      style: {
                        text: `${line.name} ${line.value}`,
                        x: x + label.left,
                        y: top - labelRow + 3,
                        fill: theme.text,
                        fontSize: smallText,
                        fontFamily,
                      },
                    },
                  ]
                : []),
            ];
          }),
        ],
      };
    },
  };
}

/** The numbers under the bars that fit: every one, or each second, fifth, or tenth, and so on. */
export function shownTicks(ticks: DistributionTick[], slot: number): DistributionTick[] {
  const gap = 10;
  const span = ({ text, at }: DistributionTick) => {
    const half = smallWidth(text) / 2;
    return [at * slot - half, at * slot + half] as const;
  };
  const apart = (a: DistributionTick, b: DistributionTick) => span(a)[1] + gap <= span(b)[0] || span(b)[1] + gap <= span(a)[0];
  const tails = ticks.filter(({ rank }) => rank === null);
  const others = ticks.filter((item) => item.rank !== null && tails.every((tail) => apart(item, tail)));
  for (let power = 1; power <= 1e6; power *= 10) {
    for (const step of [power, 2 * power, 5 * power]) {
      const chosen = others.filter(({ rank }) => rank! % step === 0);
      if (chosen.every((item, i) => i === 0 || apart(chosen[i - 1]!, item))) {
        return [...tails, ...chosen];
      }
    }
  }
  return tails;
}

/** A point's width in pixels: its area follows its size, so the largest is this wide. */
const largestPoint = 40;
const smallestPoint = 4;
/** Points without a size column, large enough to see and to point at. */
const plainPoint = 9;

function compileScatter(chart: ResolvedScatterChart, theme: ChartTheme): EChartsCoreOption {
  const { config, groups, largestSize } = chart;
  const colors = groupColors(chart, theme);
  const legend = compileLegend(config, groups.map((group) => group.name), groups.length > 1, theme);
  const { titleHeight, legendSpace, sideSpace } = layout(config, legend.show);
  const side = config.legend?.position ?? 'top';
  const width = (size: number | null) =>
    largestSize === null
      ? plainPoint
      : size === null || largestSize === 0
        ? smallestPoint
        : Math.max(smallestPoint, largestPoint * Math.sqrt(size / largestSize));
  const sizeNote = config.size && `Point size: ${config.size.label ?? config.size.column}`;

  const axis = (name: 'x' | 'y') => {
    const settings = config[name];
    const largest = Math.max(...groups.flatMap((group) => group.points.map((point) => Math.abs(point[name]))));
    const time = name === 'x' && chart.xTime;
    const format = settings.format?.type === 'date' ? undefined : settings.format;
    const compact = largest >= 10_000;
    const tick = numberFormatter(
      format ? (format.type === 'percent' ? format : { compact, ...format }) : { type: 'number', compact },
    );
    return {
      type: time ? 'time' : settings.scale === 'log' ? 'log' : 'value',
      name: settings.label,
      nameLocation: 'middle',
      nameGap: name === 'x' ? 28 : 48,
      nameTextStyle: { color: theme.mutedText },
      min: settings.min,
      max: settings.max,
      // Points needn't start at zero, so the axes fit the values.
      scale: true,
      axisLabel: {
        color: theme.mutedText,
        hideOverlap: true,
        formatter: time ? (settings.format ? chart.xLabel : undefined) : (value: number) => tick(value),
      },
      axisLine: { show: name === 'x', lineStyle: { color: theme.axisLine } },
      axisTick: { show: false },
      splitLine: { show: settings.gridLines ?? true, lineStyle: { color: theme.gridLine, type: 'solid' } },
    };
  };

  const series: ScatterSeriesOption[] = groups.map((group, i) => ({
    type: 'scatter',
    name: group.name,
    // Each point carries its place in the group, so the tooltip can find its row.
    data: group.points.map((point, j) => [point.x, point.y, j]),
    symbolSize: (_value: unknown, params: { dataIndex: number }) => width(group.points[params.dataIndex]?.size ?? null),
    // See-through, with a ring of the background, so piled-up points show as darker.
    itemStyle: { color: colors[i], opacity: 0.75, borderColor: theme.surface, borderWidth: 1 },
    emphasis: { itemStyle: { opacity: 1 } },
  }));

  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    useUTC: true,
    textStyle: { fontFamily },
    title: compileTitle(config, theme),
    legend: { ...legend, ...(side === 'top' && { top: titleHeight }) },
    grid: {
      outerBoundsMode: 'same',
      outerBoundsContain: 'all',
      top: titleHeight + legendSpace('top') + 8,
      bottom: legendSpace('bottom') + (sizeNote ? 28 : 8),
      left: 8 + sideSpace('left'),
      right: 16 + sideSpace('right'),
    },
    tooltip: {
      show: config.tooltip?.show ?? true,
      trigger: 'item',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      textStyle: { color: theme.text, fontSize: 13, fontFamily },
      formatter: (params: unknown) => scatterTooltipContent(chart, colors, theme, params),
    },
    xAxis: axis('x'),
    yAxis: axis('y'),
    series,
    // Says what a point's size stands for, since the legend only names the colors.
    ...(sizeNote && {
      graphic: [
        {
          type: 'text',
          right: 16,
          bottom: legendSpace('bottom') + 4,
          style: { text: sizeNote, fill: theme.mutedText, fontSize: 12, fontFamily },
        },
      ],
    }),
  };
}

/**
 * The bars of an A/B test: its groups side by side at each step. The title and
 * results are drawn as text around them. The width, in pixels, says what
 * labels there's room for.
 */
export function compileSteps(chart: ResolvedAbTest, theme: ChartTheme, width: number): EChartsCoreOption {
  const { config, steps, groups, goal, decimals } = chart;
  const colors = abTestColors(chart, theme);
  // Everyone is at the first step, so with only two there's one worth drawing.
  const shown = steps.length === 2 ? [1] : steps.map((_, i) => i);
  const marks = groups.map((group) => {
    const verdict = verdictOf(chart, group);
    return verdict ? { higher: '↑', lower: '↓', within: '✓', unclear: '' }[verdict.mark] : '';
  });
  // Without the axis, each step has a slot, and most of it is shared by the bars.
  const slot = (width - 50) / shown.length;
  const space = Math.min(53, (slot * 0.86) / groups.length);
  const fontSize = space < 42 ? 11 : smallText;
  const longest = Math.max(
    ...groups.flatMap(({ shares }) => shown.map((step) => (step > 0 && shares[step] ? writeRate(shares[step], decimals).length : 0))),
  );
  const hasRoom = space >= longest * fontSize * 0.57 + 2;
  // Labels go above the bars, so tall bars need room there.
  const tallest = Math.max(...groups.flatMap(({ shares }) => shown.filter((step) => step > 0).map((step) => shares[step] ?? 0)));
  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    textStyle: { fontFamily },
    grid: { outerBoundsMode: 'same', outerBoundsContain: 'all', top: shown.length === 1 || tallest > 0.8 ? 34 : 8, bottom: 4, left: 4, right: 8 },
    tooltip: {
      ...abTestTooltip(config, theme),
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: unknown) => {
        const { dataIndex } = (params as { dataIndex: number }[])[0] ?? { dataIndex: -1 };
        return abTestTooltipContent(chart, colors, theme, shown[dataIndex], null);
      },
    },
    xAxis: {
      type: 'category',
      data: shown.map((step) => ({
        value: steps[step]!,
        textStyle: step === goal ? { color: theme.text, fontWeight: 600 } : { color: theme.mutedText },
      })),
      axisLabel: { interval: 0, width: Math.max(20, slot - 8), overflow: 'truncate' },
      axisLine: { lineStyle: { color: theme.axisLine } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'value',
      min: 0,
      ...(shown.length > 1 ? { max: 1, interval: 0.25 } : { splitNumber: 4 }),
      axisLabel: { color: theme.mutedText, formatter: numberFormatter({ type: 'percent' }), hideOverlap: true },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: theme.gridLine, type: 'solid' } },
    },
    series: groups.map(
      ({ name, shares }, i): BarSeriesOption => ({
        type: 'bar',
        name,
        barMaxWidth: 50,
        barGap: '6%',
        barCategoryGap: '14%',
        itemStyle: { color: colors[i], borderRadius: [4, 4, 0, 0] },
        label: { show: true, position: 'top', color: theme.text, fontSize, lineHeight: 14 },
        data: shown.map((step) => {
          const share = shares[step] ?? null;
          const isGoal = step === goal;
          const mark = isGoal ? marks[i]! : '';
          const rate = share !== null && hasRoom ? writeRate(share, decimals) : '';
          return {
            value: share,
            label: {
              // The first step is always everyone, which needs no label.
              show: share !== null && step > 0,
              fontWeight: isGoal ? 600 : 400,
              formatter: () => [mark, rate].filter(Boolean).join('\n'),
            },
          };
        }),
      }),
    ),
  };
}

/** One group of an A/B test as a funnel, with each step's name and numbers above its bar, in some width in pixels. */
export function compileGroupFunnel(chart: ResolvedAbTest, index: number, theme: ChartTheme, width: number): EChartsCoreOption {
  const { config, steps, goal, decimals } = chart;
  const colors = abTestColors(chart, theme);
  const { counts, shares } = chart.groups[index]!;
  const weight = (step: number) => (step === goal ? 600 : 400);
  const above = { show: true, fontSize: smallText, silent: true };
  const numbers = steps.map((_, step) => {
    const share = shares[step] ?? null;
    return `${counts[step]!.toLocaleString()}${step === 0 || share === null ? '' : `  ${writeRate(share, decimals)}`}`;
  });
  return {
    animationDuration: 300,
    animationDurationUpdate: 200,
    textStyle: { fontFamily },
    grid: { top: 14, bottom: -8, left: 0, right: 0 },
    tooltip: {
      ...abTestTooltip(config, theme),
      trigger: 'item',
      formatter: (params: unknown) =>
        abTestTooltipContent(chart, colors, theme, (params as { dataIndex: number }).dataIndex, index),
    },
    xAxis: { type: 'value', show: false, min: 0, max: 1 },
    yAxis: { type: 'category', show: false, inverse: true, data: steps.map((_, i) => String(i)) },
    series: [
      {
        // The whole width of each step, which holds the numbers at its end.
        type: 'bar',
        barWidth: 12,
        itemStyle: { color: theme.gridLine, borderRadius: 3 },
          data: numbers.map((text, step) => ({
          value: 1,
          label: {
            ...above,
            position: ['100%', -17],
            align: 'right',
            color: theme.text,
            fontWeight: weight(step),
            formatter: () => text,
          },
        })),
      },
      {
        type: 'bar',
        barWidth: 12,
        barGap: '-100%',
        itemStyle: { color: colors[index], borderRadius: 3 },
        data: steps.map((name, step) => ({
          value: shares[step] ?? 0,
          label: {
            ...above,
            position: [0, -17],
            color: step === goal ? theme.text : theme.mutedText,
            fontWeight: weight(step),
            width: Math.max(30, width - smallWidth(numbers[step]!) - 8),
            overflow: 'truncate',
            formatter: () => name,
          },
        })),
      },
    ] as BarSeriesOption[],
  };
}

const abTestTooltip = (config: ResolvedAbTest['config'], theme: ChartTheme) => ({
  show: config.tooltip?.show ?? true,
  confine: true,
  backgroundColor: theme.surface,
  borderColor: theme.axisLine,
  textStyle: { color: theme.text, fontSize: 13, fontFamily },
});
