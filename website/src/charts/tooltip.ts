import { writeRate } from './abTestWords';
import type { Overlay } from './analyze/overlay';
import { amountFormatter, numberFormatter } from './format';
import {
  seriesFormat,
  stageShares,
  type ResolvedAbTest,
  type ResolvedDistribution,
  type ResolvedFunnelChart,
  type ResolvedNumberChart,
  type ResolvedPieChart,
  type ResolvedScatterChart,
  type ResolvedSeriesChart,
  type ResolvedTreemap,
} from './resolve';
import { stretchesAt, zonesHolding, type PlacedHighlight } from './highlights';
import { configColor, type ChartTheme } from './theme';

interface Hovered {
  seriesIndex: number;
  dataIndex: number;
}

/**
 * Builds the tooltip. Names and values come from people's data, so they only
 * ever go into text nodes: never build HTML from them.
 */
export function tooltipContent(
  chart: ResolvedSeriesChart,
  colors: string[],
  theme: ChartTheme,
  params: unknown,
  overlay: Overlay | null = null,
): HTMLElement | string {
  const { x } = chart;
  const isCategory = x.type === 'category';
  // Reference lines, and what an analysis adds, come after the real series.
  const items = ([params].flat() as Hovered[]).filter((item) => item.seriesIndex < chart.series.length);
  const root = document.createElement('div');
  // The zones that some value here is in, whose notes come last.
  const zones = new Set<PlacedHighlight>();

  for (const { seriesIndex, dataIndex } of items) {
    const series = chart.series[seriesIndex]!;
    const point = isCategory ? series.points.find(({ x: slot }) => slot === dataIndex) : series.points[dataIndex];
    if (!root.hasChildNodes()) {
      const place = isCategory ? x.labels[dataIndex] : point && x.label(point.x);
      const at = isCategory ? dataIndex : point?.x;
      if (at !== undefined) {
        stretchesAt(chart.highlights, at).forEach((item) => root.append(highlightRow(item, highlightColor(item, theme), theme)));
      }
      root.append(element('div', place ?? '', { color: theme.mutedText, marginBottom: '4px' }));
    }
    if (!point) {
      continue; // This series has no row here.
    }
    const inZones = point.y === null ? [] : zonesHolding(chart.highlights, series.axis, point.y);
    inZones.forEach((zone) => zones.add(zone));
    const format = seriesFormat(chart, series);
    const write = numberFormatter(tooltipFormat(format));
    const row = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
    row.append(
      element('span', '', { width: '12px', height: '3px', borderRadius: '2px', background: colors[seriesIndex]! }),
      element('span', point.text === null ? 'null' : write(point.text), { fontWeight: '600' }),
      element('span', series.name, { color: theme.mutedText }),
      ...inZones.filter((zone) => zone.label).map((zone) => element('span', `· ${zone.label}`, { color: theme.text })),
    );
    root.append(row);
    const expected = seriesIndex === overlay?.series ? overlay.expected.get(point.x) : undefined;
    if (expected) {
      const amount = amountFormatter(format);
      const place = { inside: 'Within', above: 'Above', below: 'Below' }[expected.place];
      const text = `${place} the expected ${amount(expected.low)} to ${amount(expected.high)}`;
      root.append(element('div', text, { color: theme.mutedText, marginLeft: '20px' }));
    }
  }
  for (const zone of [...zones].filter((item) => item.note)) {
    root.append(highlightRow(zone, highlightColor(zone, theme), theme, true));
  }
  return root.hasChildNodes() ? root : '';
}

/** The color of a highlight: its own, or gray. */
function highlightColor(item: PlacedHighlight, theme: ChartTheme): string {
  return item.config.color ? configColor(item.config.color, theme) : theme.mutedText;
}

/** A highlight's color, label, and note, as one part of a tooltip. */
function highlightRow(item: PlacedHighlight, color: string, theme: ChartTheme, last = false): HTMLElement {
  const row = element('div', '', {
    display: 'flex',
    gap: '8px',
    maxWidth: '280px',
    whiteSpace: 'normal',
    lineHeight: '18px',
    ...(last ? { marginTop: '6px' } : { marginBottom: '6px' }),
  });
  const swatch = element('span', '', {
    flex: 'none',
    width: '10px',
    height: '10px',
    marginTop: '4px',
    borderRadius: '2px',
    background: color,
    opacity: '0.6',
  });
  const words = element('div', '', {});
  if (item.label) {
    words.append(element('div', item.label, { fontWeight: '600' }));
  }
  if (item.note) {
    words.append(element('div', item.note, { color: theme.mutedText }));
  }
  row.append(swatch, words);
  return row;
}

/** The tooltip for pointing at a highlight itself, when the chart doesn't list its values at each place. */
export function highlightTooltipContent(item: PlacedHighlight, color: string, theme: ChartTheme): HTMLElement {
  const root = document.createElement('div');
  const row = highlightRow(item, color, theme, true);
  row.style.marginTop = '0';
  root.append(row);
  return root;
}

/** Builds the tooltip for a slice of a pie, again only from text nodes. */
export function pieTooltipContent(chart: ResolvedPieChart, colors: string[], theme: ChartTheme, params: unknown): HTMLElement | string {
  const { dataIndex } = params as Hovered;
  const slice = chart.slices[dataIndex];
  if (!slice) {
    return '';
  }
  const write = numberFormatter(tooltipFormat(chart.config.value.format));
  const share = numberFormatter({ type: 'percent', decimals: 1 })(slice.value / chart.total);
  const root = document.createElement('div');
  const row = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
  row.append(
    element('span', '', { width: '10px', height: '10px', borderRadius: '2px', background: colors[dataIndex]! }),
    element('span', slice.name, { color: theme.mutedText }),
  );
  root.append(row, element('div', `${write(slice.text)} · ${share}`, { fontWeight: '600', marginTop: '2px' }));
  return root;
}

/** Builds the tooltip for a tile: its name, its group if there are any, its value, and its share. */
export function treemapTooltipContent(
  chart: ResolvedTreemap,
  colors: string[],
  theme: ChartTheme,
  params: unknown,
): HTMLElement | string {
  const { seriesIndex, dataIndex } = params as Hovered;
  const group = chart.groups[seriesIndex];
  const tile = group?.tiles[dataIndex];
  if (!group || !tile) {
    return '';
  }
  const write = numberFormatter(tooltipFormat(chart.config.value.format));
  const share = numberFormatter({ type: 'percent', decimals: 1 })(tile.value / chart.total);
  const root = document.createElement('div');
  root.append(element('div', tile.name, { fontWeight: '600' }));
  if (chart.config.groupBy) {
    const row = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
    row.append(
      element('span', '', { width: '10px', height: '10px', borderRadius: '2px', background: colors[seriesIndex]! }),
      element('span', group.name, { color: theme.mutedText }),
    );
    root.append(row);
  }
  root.append(element('div', `${write(tile.text)} · ${share}`, { marginTop: '2px' }));
  return root;
}

/** Builds the tooltip for a stage: its value, and how it compares with the first and the one before. */
export function funnelTooltipContent(
  chart: ResolvedFunnelChart,
  colors: string[],
  theme: ChartTheme,
  params: unknown,
): HTMLElement | string {
  const { dataIndex } = params as Hovered;
  const stage = chart.stages[dataIndex];
  if (!stage) {
    return '';
  }
  const write = numberFormatter(tooltipFormat(chart.config.value.format));
  const percent = numberFormatter({ type: 'percent', decimals: 1 });
  const root = document.createElement('div');
  const heading = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
  heading.append(
    element('span', '', { width: '10px', height: '10px', borderRadius: '2px', background: colors[dataIndex]! }),
    element('span', stage.name, { color: theme.mutedText }),
  );
  root.append(
    heading,
    element('div', stage.text === null ? 'No value' : write(stage.text), { fontWeight: '600', marginTop: '2px' }),
  );
  const shares = stageShares(chart, dataIndex);
  const rows: [string, number | null][] = [
    ['Of the first stage', dataIndex === 0 ? null : shares.first],
    ['Of the stage before', shares.previous],
  ];
  for (const [label, share] of rows) {
    if (share !== null) {
      const row = element('div', '', {
        display: 'flex',
        justifyContent: 'space-between',
        gap: '12px',
        lineHeight: '20px',
      });
      row.append(
        element('span', label, { color: theme.mutedText }),
        element('span', percent(share), { fontWeight: '600' }),
      );
      root.append(row);
    }
  }
  return root;
}

/** Builds the tooltip for a bar of a distribution: its values, how many there are, and how much of the whole. */
export function distributionTooltipContent(
  chart: ResolvedDistribution,
  color: string,
  theme: ChartTheme,
  params: unknown,
): HTMLElement | string {
  // Pointing anywhere above or on a bar shows it, since the bars of a tail can be very low.
  const { dataIndex } = (params as Hovered[])[0] ?? { dataIndex: -1 };
  const bar = chart.bars.find(({ slot }) => slot === dataIndex);
  if (!bar) {
    return '';
  }
  const percent = numberFormatter({ type: 'percent', decimals: 1 });
  const root = document.createElement('div');
  const heading = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
  heading.append(
    element('span', '', { width: '10px', height: '10px', borderRadius: '2px', background: color }),
    element('span', bar.name, { fontWeight: '600' }),
  );
  root.append(heading);
  for (const [label, value] of [
    ['Share', percent(bar.share)],
    ['Count', bar.count.toLocaleString()],
  ] as const) {
    const row = element('div', '', { display: 'flex', justifyContent: 'space-between', gap: '12px', lineHeight: '20px' });
    row.append(element('span', label, { color: theme.mutedText }), element('span', value, { fontWeight: '600' }));
    root.append(row);
  }
  if (bar.upTo) {
    const { share, limit } = bar.upTo;
    root.append(element('div', `${percent(share)} are ${limit}`, { color: theme.mutedText, lineHeight: '20px' }));
  }
  return root;
}

/** Builds the tooltip for a step of an A/B test: how many reached it, in every group or in one. */
export function abTestTooltipContent(
  chart: ResolvedAbTest,
  colors: string[],
  theme: ChartTheme,
  step: number | undefined,
  only: number | null,
): HTMLElement | string {
  const name = step === undefined ? undefined : chart.steps[step];
  if (step === undefined || name === undefined) {
    return '';
  }
  const root = document.createElement('div');
  root.append(element('div', name, { color: theme.mutedText, marginBottom: '4px' }));
  chart.groups.forEach((group, i) => {
    if (only !== null && only !== i) {
      return;
    }
    const share = group.shares[step] ?? null;
    const numbers = `${group.counts[step]!.toLocaleString()} of ${group.counts[0]!.toLocaleString()}`;
    const row = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
    row.append(
      element('span', '', { width: '10px', height: '10px', borderRadius: '2px', background: colors[i]! }),
      element('span', share === null ? '–' : writeRate(share, chart.decimals), { fontWeight: '600' }),
      element('span', group.name, { color: theme.mutedText }),
      element('span', numbers, { color: theme.mutedText, marginLeft: 'auto', paddingLeft: '12px' }),
    );
    root.append(row);
  });
  return root;
}

/** Builds the tooltip for a point: its name, then every value it's drawn from. */
export function scatterTooltipContent(
  chart: ResolvedScatterChart,
  colors: string[],
  theme: ChartTheme,
  params: unknown,
): HTMLElement | string {
  const { seriesIndex, dataIndex } = params as Hovered;
  const group = chart.groups[seriesIndex];
  const point = group?.points[dataIndex];
  if (!group || !point) {
    return '';
  }
  const { config } = chart;
  const root = document.createElement('div');
  if (point.name !== null) {
    root.append(element('div', point.name, { fontWeight: '600', marginBottom: '2px' }));
  }
  if (config.colorBy) {
    const row = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
    row.append(
      element('span', '', { width: '10px', height: '10px', borderRadius: '50%', background: colors[seriesIndex]! }),
      element('span', group.name, { color: theme.mutedText }),
    );
    root.append(row);
  }
  const x = chart.xTime
    ? chart.xLabel(point.x)
    : numberFormatter(tooltipFormat(numberOnly(config.x.format)))(point.xText);
  const values: [string, string][] = [
    [config.x.label ?? config.x.column, x],
    [config.y.label ?? config.y.column, numberFormatter(tooltipFormat(config.y.format))(point.yText)],
  ];
  if (config.size) {
    const size = point.sizeText === null ? 'null' : numberFormatter(tooltipFormat(config.size.format))(point.sizeText);
    values.push([config.size.label ?? config.size.column, size]);
  }
  for (const [name, value] of values) {
    const row = element('div', '', { display: 'flex', gap: '8px', lineHeight: '20px' });
    row.append(element('span', name, { color: theme.mutedText }), element('span', value, { fontWeight: '600' }));
    root.append(row);
  }
  return root;
}

/** Builds the tooltip for a point of a number chart's history: its place and value, such as "Mar 2026 · $1,100". */
export function historyTooltipContent(chart: ResolvedNumberChart, theme: ChartTheme, params: unknown): HTMLElement | string {
  const hovered = (params as Hovered[]).find(({ seriesIndex }) => seriesIndex === 0);
  const point = hovered && chart.history?.points[hovered.dataIndex];
  if (!point) {
    return '';
  }
  const write = numberFormatter(tooltipFormat(chart.config.value.format));
  const root = element('div', '', { display: 'flex', gap: '6px', lineHeight: '20px', whiteSpace: 'nowrap' });
  root.append(
    element('span', point.place, { color: theme.mutedText }),
    element('span', '·', { color: theme.mutedText }),
    element('span', point.text === null ? 'No value' : write(point.text), { fontWeight: '600' }),
  );
  return root;
}

/** A format for numbers, leaving out a date format, which an X of numbers can't use. */
function numberOnly<T extends { type: string }>(format: T | undefined): Exclude<T, { type: 'date' }> | undefined {
  return format?.type === 'date' ? undefined : (format as Exclude<T, { type: 'date' }> | undefined);
}

/** Tooltips show the full value even where the axis shortens it. */
function tooltipFormat<T extends { type: string } | undefined>(format: T): T {
  return format && 'compact' in format ? { ...format, compact: false } : format;
}

function element(tag: string, text: string, style: Partial<CSSStyleDeclaration>): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = text;
  Object.assign(node.style, style);
  return node;
}
