import { BarChart, CustomChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
import {
  DataZoomComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { init, use as register, type EChartsCoreOption, type EChartsType } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

import type { Plot, RawPointer } from './compile';

// Only the parts we use, which keeps the download small.
register([
  BarChart,
  CustomChart,
  LineChart,
  PieChart,
  ScatterChart,
  GridComponent,
  GraphicComponent,
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkPointComponent,
  CanvasRenderer,
]);

/** What a chart's pointer does, for a chart that can be marked on, as in the editor. */
export interface PointerHandlers {
  /**
   * While marking, the chart's own tooltip and zoom pause, and a drag reports
   * where it starts, goes, and ends. A click without a drag reports the same.
   */
  marking: boolean;
  onDrag: (stage: 'start' | 'move' | 'end', at: RawPointer) => void;
  /** A click on the chart while not marking. */
  onClick: (at: RawPointer) => void;
}

interface Props {
  option: EChartsCoreOption;
  /** Describes the chart to screen readers. */
  label: string;
  pointer?: PointerHandlers;
  /** Draws changes at once, as while a band follows a drag. */
  still?: boolean;
}

/** Step 4: draws ECharts options, filling its parent. Load it lazily, since it brings in ECharts. */
export default function EChart({ option, label, pointer, still = false }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  // The latest handlers, so that ECharts' own listener needn't change.
  const handlers = useRef(pointer);
  useEffect(() => {
    handlers.current = pointer;
  });

  useEffect(() => {
    const element = parent.current!;
    const instance = init(element);
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element);
    instance.getZr().on('click', (event) => {
      const native = event.event as unknown as MouseEvent | undefined;
      if (handlers.current && !handlers.current.marking && native) {
        handlers.current.onClick(readPointer(instance, event.offsetX, event.offsetY, [native.clientX, native.clientY]));
      }
    });
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    chart.current!.setOption({ ...option, animation: !reduced && !still }, { notMerge: true });
  }, [option, still]);

  const dragging = useRef(false);
  const at = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return readPointer(chart.current!, event.clientX - box.left, event.clientY - box.top, [event.clientX, event.clientY]);
  };

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <div ref={parent} role="img" aria-label={label} style={{ width: '100%', height: '100%' }} />
      {pointer?.marking && (
        // Over the chart, so that nothing reaches its tooltip or zoom.
        <div
          data-marking
          style={{ position: 'absolute', inset: 0, cursor: 'crosshair', touchAction: 'none' }}
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            event.currentTarget.setPointerCapture(event.pointerId);
            dragging.current = true;
            pointer.onDrag('start', at(event));
          }}
          onPointerMove={(event) => dragging.current && pointer.onDrag('move', at(event))}
          onPointerUp={(event) => {
            if (dragging.current) {
              dragging.current = false;
              pointer.onDrag('end', at(event));
            }
          }}
          onPointerCancel={() => {
            dragging.current = false;
          }}
        />
      )}
    </div>
  );
}

/** The parts of ECharts' model this reads, which its types leave out. */
interface Model {
  getComponent(type: string, index: number): { coordinateSystem?: { getRect?: () => Plot } } | undefined;
}

/** Reads the values under a point of the chart, as if it were in the plot. */
function readPointer(instance: EChartsType, x: number, y: number, client: [number, number]): RawPointer {
  const model = (instance as unknown as { getModel(): Model }).getModel();
  const rect = model.getComponent('grid', 0)?.coordinateSystem?.getRect?.();
  const plot = rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
  const clamp = (value: number, low: number, size: number) => Math.min(Math.max(value, low), low + size);
  const [inX, inY] = plot ? [clamp(x, plot.x, plot.width), clamp(y, plot.y, plot.height)] : [x, y];
  const read = (type: 'xAxis' | 'yAxis') => {
    const valueAt = (i: number, pixel: number) => {
      const value: unknown = instance.convertFromPixel({ [`${type}Index`]: i }, pixel);
      return typeof value === 'number' ? value : Array.isArray(value) ? Number(value[0]) : Number.NaN;
    };
    // Along X, from left to right, and along Y, from the bottom up.
    const edges = plot && (type === 'xAxis' ? [plot.x, plot.x + plot.width] : [plot.y + plot.height, plot.y]);
    const values: number[] = [];
    const ranges: ([number, number] | null)[] = [];
    for (let i = 0; model.getComponent(type, i); i++) {
      values.push(valueAt(i, type === 'xAxis' ? inX : inY));
      ranges.push(edges ? [valueAt(i, edges[0]!), valueAt(i, edges[1]!)] : null);
    }
    return [values, ranges] as const;
  };
  const [xAxes, xRanges] = read('xAxis');
  const [yAxes, yRanges] = read('yAxis');
  return { pixel: [x, y], client, plot, xAxes, yAxes, xRanges, yRanges };
}
