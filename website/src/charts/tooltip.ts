import { numberFormatter } from './format';
import type { ResolvedChart } from './resolve';
import type { ChartTheme } from './theme';

interface Hovered {
  seriesIndex: number;
  dataIndex: number;
}

/**
 * Builds the tooltip. Names and values come from people's data, so they only
 * ever go into text nodes: never build HTML from them.
 */
export function tooltipContent(
  chart: ResolvedChart,
  colors: string[],
  theme: ChartTheme,
  params: unknown,
): HTMLElement | string {
  const { x, axes } = chart;
  const isCategory = x.type === 'category';
  // Reference lines come after the real series.
  const items = ([params].flat() as Hovered[]).filter((item) => item.seriesIndex < chart.series.length);
  const root = document.createElement('div');

  for (const { seriesIndex, dataIndex } of items) {
    const series = chart.series[seriesIndex]!;
    const point = isCategory ? series.points.find(({ x: slot }) => slot === dataIndex) : series.points[dataIndex];
    if (!root.hasChildNodes()) {
      const place = isCategory ? x.labels[dataIndex] : point && x.label(point.x);
      root.append(element('div', place ?? '', { color: theme.mutedText, marginBottom: '4px' }));
    }
    if (!point) {
      continue; // This series has no row here.
    }
    const write = numberFormatter(tooltipFormat(axes[series.axis]!.format));
    const row = element('div', '', { display: 'flex', alignItems: 'center', gap: '8px', lineHeight: '20px' });
    row.append(
      element('span', '', { width: '12px', height: '3px', borderRadius: '2px', background: colors[seriesIndex]! }),
      element('span', point.text === null ? 'null' : write(point.text), { fontWeight: '600' }),
      element('span', series.name, { color: theme.mutedText }),
    );
    root.append(row);
  }
  return root.hasChildNodes() ? root : '';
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
