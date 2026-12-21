import { Box, Stack } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { useMemo, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

import {
  arrange,
  columns,
  floatUp,
  gap,
  pixelHeight,
  readingOrder,
  rowHeight,
  stackBelow,
  type Place,
  type Placed,
} from './layout';

/** What a box needs to be moved and resized: props for its two handles. */
export interface Handles {
  move: HandleProps;
  resize: HandleProps;
  /** Whether this box is being dragged now. */
  dragging: boolean;
}

export interface HandleProps {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  style: CSSProperties;
}

interface Props<T extends Placed> {
  items: T[];
  /** Given in edit mode, to move or resize a chart. */
  onPlace?: (id: string, place: Place) => void;
  children: (item: T, handles: Handles | null) => ReactNode;
}

interface Drag {
  id: string;
  kind: 'move' | 'resize';
  start: Place;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

/** Where a dragged chart would land, snapped to the grid. */
function snap(d: Drag, columnStep: number, rowStep: number): Place {
  const across = Math.round(d.dx / columnStep);
  const down = Math.round(d.dy / rowStep);
  return d.kind === 'move'
    ? { ...d.start, column: d.start.column + across, row: d.start.row + down }
    : { ...d.start, width: d.start.width + across, height: d.start.height + down };
}

const keySteps: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * Lays charts out on the 16-column grid, which fills the page's width. Rows
 * follow the column width, so charts keep their shape. On a narrow screen,
 * charts stack in reading order, and can't be moved.
 *
 * In edit mode, each box's handles move or resize it with the pointer or the
 * arrow keys. While dragging, the box follows the pointer, and a shadow shows
 * where it will land.
 */
export function DashboardGrid<T extends Placed>({ items, onPlace, children }: Props<T>) {
  const { ref, width } = useElementSize();
  const [drag, setDrag] = useState<Drag | null>(null);
  // Until the width is known, it's laid out as a grid.
  const stacked = width > 0 && width < stackBelow;
  const row = rowHeight(width || 1040);
  const columnStep = ((width || 1040) + gap) / columns;
  const rowStep = row + gap;

  const placed = useMemo(
    () => (drag ? arrange(items, drag.id, snap(drag, columnStep, rowStep)) : floatUp(items)),
    [items, drag, columnStep, rowStep],
  );

  const handles = (item: T): Handles | null => {
    if (!onPlace || stacked) {
      return null;
    }
    const make = (kind: Drag['kind']): HandleProps => ({
      onPointerDown: (event) => {
        if (event.button !== 0) {
          return;
        }
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ id: item.id, kind, start: item.place, x: event.clientX, y: event.clientY, dx: 0, dy: 0 });
      },
      onPointerMove: (event) => {
        setDrag((d) => (d && d.id === item.id ? { ...d, dx: event.clientX - d.x, dy: event.clientY - d.y } : d));
      },
      onPointerUp: (event) => {
        if (drag?.id === item.id) {
          const done = { ...drag, dx: event.clientX - drag.x, dy: event.clientY - drag.y };
          onPlace(item.id, snap(done, columnStep, rowStep));
        }
        setDrag(null);
      },
      onPointerCancel: () => setDrag(null),
      onKeyDown: (event) => {
        const step = keySteps[event.key];
        if (!step) {
          return;
        }
        event.preventDefault();
        const [across, down] = step;
        const { place } = item;
        onPlace(
          item.id,
          kind === 'move'
            ? { ...place, column: place.column + across, row: place.row + down }
            : { ...place, width: place.width + across, height: place.height + down },
        );
      },
      style: { touchAction: 'none', cursor: kind === 'move' ? (drag ? 'grabbing' : 'grab') : 'nwse-resize' },
    });
    return { move: make('move'), resize: make('resize'), dragging: drag?.id === item.id };
  };

  if (stacked) {
    return (
      <Stack ref={ref} gap={gap}>
        {readingOrder(placed).map((item) => (
          <Box key={item.id} h={pixelHeight(item.place.height, 40)}>
            {children(item, null)}
          </Box>
        ))}
      </Stack>
    );
  }

  const area = ({ column, row: top, width: w, height: h }: Place): CSSProperties => ({
    gridColumn: `${column + 1} / span ${w}`,
    gridRow: `${top + 1} / span ${h}`,
  });
  const dragged = drag && placed.find((item) => item.id === drag.id);

  return (
    <Box
      ref={ref}
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridAutoRows: `${row}px`,
        gap,
        userSelect: drag ? 'none' : undefined,
      }}
    >
      {dragged && (
        <Box
          aria-hidden
          data-testid="landing-shadow"
          style={{
            ...area(dragged.place),
            borderRadius: 'var(--mantine-radius-default)',
            border: '2px dashed var(--mantine-color-blue-filled)',
            background: 'var(--mantine-color-blue-light)',
          }}
        />
      )}
      {placed.map((item) => {
        const isDragged = drag?.id === item.id;
        // The dragged box follows the pointer, from where it started.
        const follow: CSSProperties = {};
        if (isDragged && drag) {
          const { start } = drag;
          if (drag.kind === 'move') {
            follow.transform = `translate(${(start.column - item.place.column) * columnStep + drag.dx}px, ${(start.row - item.place.row) * rowStep + drag.dy}px)`;
          } else {
            follow.gridColumn = `${start.column + 1} / span ${start.width}`;
            follow.gridRow = `${start.row + 1} / span ${start.height}`;
            follow.width = Math.max(2 * columnStep - gap, start.width * columnStep - gap + drag.dx);
            follow.height = Math.max(2 * rowStep - gap, start.height * rowStep - gap + drag.dy);
          }
          follow.zIndex = 2;
          follow.opacity = 0.9;
        }
        return (
          <Box key={item.id} miw={0} pos="relative" style={{ ...area(item.place), ...follow }}>
            {children(item, handles(item))}
          </Box>
        );
      })}
    </Box>
  );
}
