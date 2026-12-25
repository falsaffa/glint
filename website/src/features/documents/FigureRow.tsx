import { Box } from '@mantine/core';
import { createContext, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

import { ChartFigure } from './ChartFigure';
import { holdStill } from './holdStill';
import { rowHeights, splits, type Block, type FixedValue } from './documentSlice';
import { heightFrom, nextHeight, nextSplit, splitFrom } from './rows';

/** Lines of text stay short enough to read comfortably. */
export const textWidth = 680;
/** Rows of figures can be wider than text, so that two side by side aren't cramped. */
export const rowWidth = 1040;

/** What a document's blocks need from the page, wherever they're drawn, such as in the editor. */
export interface Page {
  /** Below 768px wide, rows stack. */
  narrow: boolean;
  /** A chart came near the screen, so it's time to run it. */
  onNear: (chartId: string) => void;
}

export const PageContext = createContext<Page>({ narrow: false, onNear: () => {} });

/** What a row needs while the document is edited: its split and height change, and each figure has its tools. */
export interface RowEditing {
  onSplit: (split: number) => void;
  onHeight: (height: number) => void;
  /** A figure's tools, such as its menu, by its place in the row. */
  tools: (index: number) => ReactNode;
  /** A figure's caption, written in place. */
  caption: (index: number) => ReactNode;
  /** The values chosen for a chart's filters, by its place in the row. */
  onValues: (index: number, values: FixedValue[]) => void;
}

/** The gap between two figures, where the line between them is dragged. */
const gap = 'var(--mantine-spacing-md)';

/** Where a pointer drag started, and what it changes. */
type Drag = { what: 'split'; left: number; width: number } | { what: 'height'; y: number; height: number };

/**
 * One or two figures side by side, sharing the width as the split says, in
 * twelfths. While editing, the line between them drags to change the split,
 * and the bottom edge of the charts drags to change their height, in steps,
 * as do the arrow keys on either. A chart still being made isn't shown.
 */
export function FigureRow({
  block,
  narrow,
  onNear,
  edit,
  opens,
}: {
  block: Extract<Block, { kind: 'row' }>;
  edit?: RowEditing;
  /** Where a chart's title goes, to open it in the chart editor, if it does. */
  opens?: (chartId: string) => string;
} & Page) {
  const figures = block.figures.map((figure, index) => ({ figure, index })).filter((f) => !f.figure.chart.pending);
  /** The split or height being dragged, before it's let go. */
  const [live, setLive] = useState<{ split?: number; height?: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const release = useRef<() => void>(() => {});
  const row = useRef<HTMLDivElement>(null);
  const split = live?.split ?? block.split;
  const height = live?.height ?? block.height;
  const two = figures.length === 2 && !narrow;

  const start = (what: Drag['what'], event: PointerEvent<HTMLElement>) => {
    const box = row.current?.getBoundingClientRect();
    if (!box || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    release.current = holdStill(event.currentTarget);
    drag.current =
      what === 'split' ? { what, left: box.left, width: box.width } : { what, y: event.clientY, height: block.height };
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (d?.what === 'split') {
      setLive({ split: splitFrom(event.clientX, d.left, d.width) });
    } else if (d?.what === 'height') {
      setLive({ height: heightFrom(d.height, event.clientY - d.y) });
    }
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    release.current();
    release.current = () => {};
    if (d?.what === 'split' && live?.split !== undefined && live.split !== block.split) {
      edit?.onSplit(live.split);
    } else if (d?.what === 'height' && live?.height !== undefined && live.height !== block.height) {
      edit?.onHeight(live.height);
    }
    setLive(null);
  };
  const keys = (what: Drag['what'], event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key] as -1 | 1 | undefined;
    if (!by) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (what === 'split') {
      edit?.onSplit(nextSplit(block.split, by));
    } else {
      edit?.onHeight(nextHeight(block.height, by));
    }
  };
  const handle = { onPointerMove: move, onPointerUp: end, onPointerCancel: end, contentEditable: false };

  return (
    <Box
      ref={row}
      pos="relative"
      w="100%"
      maw={rowWidth}
      mx="auto"
      display="flex"
      data-row-id={block.id}
      data-figures={figures.length}
      style={{ flexDirection: narrow ? 'column' : 'row', gap: edit && two ? 0 : gap }}
    >
      {figures.map(({ figure, index }, i) => (
        <Box
          key={figure.chart.id}
          className="glint-figure"
          pos="relative"
          miw={0}
          style={{ flex: two ? `${i === 0 ? split : 12 - split} 1 0` : '1 1 100%', order: i * 2 }}
        >
          {edit?.tools(index)}
          <ChartFigure
            chart={figure.chart}
            height={height}
            onNear={onNear}
            caption={edit?.caption(index)}
            to={opens?.(figure.chart.id)}
            onValues={edit && ((values) => edit.onValues(index, values))}
          />
        </Box>
      ))}
      {edit && two && (
        <Box
          className="glint-row-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="Width of the charts"
          aria-valuemin={splits.min}
          aria-valuemax={splits.max}
          aria-valuenow={split}
          aria-valuetext={`${split}:${12 - split}`}
          title="Drag to share the width differently, or use the arrow keys"
          tabIndex={0}
          w={gap}
          style={{ order: 1, flex: 'none' }}
          onPointerDown={(event) => start('split', event)}
          onKeyDown={(event) => keys('split', event)}
          {...handle}
        />
      )}
      {edit && (
        <Box
          className="glint-row-height"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Height of the charts"
          aria-valuemin={rowHeights.min}
          aria-valuemax={rowHeights.max}
          aria-valuenow={height}
          aria-valuetext={`${height}px`}
          title="Drag to change the height, or use the arrow keys"
          tabIndex={0}
          // Over the bottom edge of the charts, whatever their captions say below.
          style={{ top: height - 6 }}
          onPointerDown={(event) => start('height', event)}
          onKeyDown={(event) => keys('height', event)}
          {...handle}
        />
      )}
    </Box>
  );
}
