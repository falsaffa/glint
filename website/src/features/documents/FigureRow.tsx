import { Box } from '@mantine/core';
import { createContext, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

import { ChartFigure } from './ChartFigure';
import { holdStill } from './holdStill';
import { figureId, isShown, rowHeights, splits, type Block, type DocumentChart, type FixedValue } from './documentSlice';
import { ImageFigure } from './ImageFigure';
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
  /** Why the user doesn't get to see a chart, which then says so in its place. A saved document's always show. */
  hidden?: (chart: DocumentChart) => string | undefined;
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
  /** Over an image, such as a mark that it needs a description, by its place in the row. */
  marker?: (index: number) => ReactNode;
  /** Takes a figure out, such as an image that didn't upload. */
  onRemove?: (index: number) => void;
}

/** The gap between two figures, where the line between them is dragged. */
const gap = 'var(--mantine-spacing-md)';

/** Where a pointer drag started, and what it changes. */
type Drag = { what: 'split'; left: number; width: number } | { what: 'height'; y: number; height: number };

/**
 * One or two figures side by side, sharing the width as the split says, in
 * twelfths. While editing, the line between them drags to change the split,
 * and the bottom edge of the figures drags to change their height, in steps,
 * as do the arrow keys on either. A chart still being made isn't shown. An
 * image alone in its row has no height to set: it shows whole, as wide as the
 * text, or the row's whole width when it's wide.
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
  const figures = block.figures.map((figure, index) => ({ figure, index })).filter((f) => isShown(f.figure));
  const aloneImage = figures.length === 1 && figures[0]!.figure.kind === 'image';
  const onlyCharts = figures.every((f) => f.figure.kind === 'chart');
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
      maw={aloneImage && !block.wide ? textWidth : rowWidth}
      mx="auto"
      display="flex"
      data-row-id={block.id}
      data-figures={figures.length}
      data-wide={aloneImage && block.wide ? true : undefined}
      style={{ flexDirection: narrow ? 'column' : 'row', gap: edit && two ? 0 : gap }}
    >
      {figures.map(({ figure, index }, i) => (
        <Box
          key={figureId(figure)}
          className="glint-figure"
          data-kind={figure.kind}
          pos="relative"
          miw={0}
          style={{ flex: two ? `${i === 0 ? split : 12 - split} 1 0` : '1 1 100%', order: i * 2 }}
        >
          {edit?.tools(index)}
          {figure.kind === 'chart' ? (
            <ChartFigure
              chart={figure.chart}
              height={height}
              onNear={onNear}
              caption={edit?.caption(index)}
              to={opens?.(figure.chart.id)}
              onValues={edit && ((values) => edit.onValues(index, values))}
            />
          ) : (
            <ImageFigure
              figure={figure}
              height={aloneImage ? null : height}
              caption={edit?.caption(index)}
              marker={edit?.marker?.(index)}
              onRemove={edit?.onRemove && (() => edit.onRemove!(index))}
            />
          )}
        </Box>
      ))}
      {edit && two && (
        <Box
          className="glint-row-split"
          role="separator"
          aria-orientation="vertical"
          aria-label={onlyCharts ? 'Width of the charts' : 'Width of the figures'}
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
      {edit && !aloneImage && (
        <Box
          className="glint-row-height"
          role="separator"
          aria-orientation="horizontal"
          aria-label={onlyCharts ? 'Height of the charts' : 'Height of the figures'}
          aria-valuemin={rowHeights.min}
          aria-valuemax={rowHeights.max}
          aria-valuenow={height}
          aria-valuetext={`${height}px`}
          title="Drag to change the height, or use the arrow keys"
          tabIndex={0}
          // Over the bottom edge of the figures, whatever their captions say below.
          style={{ top: height - 6 }}
          onPointerDown={(event) => start('height', event)}
          onKeyDown={(event) => keys('height', event)}
          {...handle}
        />
      )}
    </Box>
  );
}
