import { ActionIcon, Box, Menu, Stack } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';

import {
  arrange,
  columns,
  floatUp,
  gap,
  pixelHeight,
  placeAt,
  readingOrder,
  rowHeight,
  rowsUsed,
  stackBelow,
  type GridBox,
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
  /** Given in edit mode, to move or resize an item. */
  onPlace?: (id: string, place: Place) => void;
  /** Given in edit mode: the items of the menu that adds something in an empty box. */
  addMenu?: (box: GridBox) => ReactNode;
  /** Whether an item is as tall as what's in it when stacked, rather than as its place. */
  fitsContent?: (item: T) => boolean;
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
  /** The page's scroll when the drag started, since the page may scroll while dragging. */
  scroll: number;
  /** Where the pointer is now. */
  px: number;
  py: number;
}

/** The drag, with the pointer now at x, y. */
function moved(d: Drag, x: number, y: number): Drag {
  return { ...d, dx: x - d.x, dy: y - d.y + window.scrollY - d.scroll, px: x, py: y };
}

/** Empty rows shown below the charts in edit mode, to drag charts into. */
const roomBelow = 6;
/** Rows shown when there's nothing on the grid. */
const emptyRows = 12;
/** How near the window's top or bottom the pointer scrolls the page while dragging. */
const scrollEdge = 64;
/** The app's header, which covers the top of the page. */
const headerHeight = 56;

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
 * Lays charts and text out on the 32-column grid, which fills the page's width. Rows
 * follow the column width, so charts keep their shape. On a narrow screen,
 * charts stack in reading order, and can't be moved.
 *
 * In edit mode, each box's handles move or resize it with the pointer or the
 * arrow keys. While dragging, the box follows the pointer, and a shadow shows
 * where it will land. Pointing at an empty box shows a plus sign there, which
 * opens a menu of what to add.
 */
export function DashboardGrid<T extends Placed>({ items, onPlace, addMenu, fitsContent, children }: Props<T>) {
  const { ref, width } = useElementSize();
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The empty box with the plus sign, which stays there while its menu is open. */
  const [plus, setPlus] = useState<(GridBox & { open: boolean }) | null>(null);
  // Whether a press on the grid only closes the menu, or stops writing.
  const pressCloses = useRef(false);
  const dragging = drag !== null;
  const px = drag?.px ?? 0;
  const py = drag?.py ?? 0;

  // Near the window's top or bottom, the page scrolls while dragging, faster nearer the edge,
  // so a chart can be moved or stretched past what fits on the screen.
  useEffect(() => {
    if (!dragging) {
      return;
    }
    let frame = 0;
    const step = () => {
      const bottom = window.innerHeight - scrollEdge;
      const top = headerHeight + scrollEdge;
      const speed = py > bottom ? py - bottom : py < top ? py - top : 0;
      const room = document.documentElement.scrollHeight - window.innerHeight;
      const by = Math.round((Math.max(-scrollEdge, Math.min(scrollEdge, speed)) / scrollEdge) * 16);
      if ((by > 0 && window.scrollY < room) || (by < 0 && window.scrollY > 0)) {
        window.scrollBy(0, by);
        // From the drag's own pointer, which a newer move may have changed since this frame began.
        setDrag((d) => d && moved(d, d.px, d.py));
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [dragging, px, py]);
  // Until the width is known, it's laid out as a grid.
  const stacked = width > 0 && width < stackBelow;
  const row = rowHeight(width || 1040);
  const columnStep = ((width || 1040) + gap) / columns;
  const rowStep = row + gap;

  const placed = useMemo(
    () => (drag ? arrange(items, drag.id, snap(drag, columnStep, rowStep)) : floatUp(items)),
    [items, drag, columnStep, rowStep],
  );

  /** The empty box under the pointer, if there is one that something fits in. */
  const emptyBox = (event: MouseEvent<HTMLElement>): GridBox | null => {
    const grid = event.currentTarget;
    const target = event.target as Element;
    // The menu isn't inside the grid on the page, though its events come here too.
    if (!addMenu || drag || !grid.contains(target) || target.closest('[data-grid-item]')) {
      return null;
    }
    const { left, top } = grid.getBoundingClientRect();
    const box = {
      column: Math.min(columns - 1, Math.floor((event.clientX - left) / columnStep)),
      row: Math.floor((event.clientY - top) / rowStep),
    };
    return placeAt(placed, box, { width: columns, height: 1 }) && box;
  };
  const writingIn = (grid: HTMLElement) =>
    document.activeElement instanceof HTMLTextAreaElement && grid.contains(document.activeElement);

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
        setDrag({
          id: item.id,
          kind,
          start: item.place,
          x: event.clientX,
          y: event.clientY,
          dx: 0,
          dy: 0,
          scroll: window.scrollY,
          px: event.clientX,
          py: event.clientY,
        });
      },
      onPointerMove: (event) => {
        setDrag((d) => (d && d.id === item.id ? moved(d, event.clientX, event.clientY) : d));
      },
      onPointerUp: (event) => {
        if (drag?.id === item.id) {
          onPlace(item.id, snap(moved(drag, event.clientX, event.clientY), columnStep, rowStep));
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
          <Box key={item.id} h={fitsContent?.(item) ? undefined : pixelHeight(item.place.height, 20)}>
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
  // In edit mode, each cell has a faint outline, with empty rows below the charts to drag them into.
  const cellRows = onPlace ? (items.length === 0 ? emptyRows : rowsUsed(placed) + roomBelow) : 0;
  const cells: ReactNode[] = [];
  for (let r = 0; r < cellRows; r++) {
    for (let c = 0; c < columns; c++) {
      cells.push(
        <Box
          key={`${c}-${r}`}
          aria-hidden
          data-testid="grid-cell"
          style={{
            gridColumn: c + 1,
            gridRow: r + 1,
            borderRadius: 'var(--mantine-radius-sm)',
            border: '1px dashed var(--mantine-color-default-border)',
            pointerEvents: 'none',
          }}
        />,
      );
    }
  }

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
      onPointerMove={(event) => {
        // A touch has no hover: tapping opens the menu.
        if (plus?.open || event.pointerType === 'touch') {
          return;
        }
        const box = writingIn(event.currentTarget) ? null : emptyBox(event);
        if (box?.column !== plus?.column || box?.row !== plus?.row) {
          setPlus(box && { ...box, open: false });
        }
      }}
      onPointerLeave={() => setPlus((p) => (p?.open ? p : null))}
      onPointerDown={(event) => {
        pressCloses.current = plus?.open === true || writingIn(event.currentTarget);
      }}
      onClick={(event) => {
        const box = pressCloses.current ? null : emptyBox(event);
        if (box) {
          setPlus({ ...box, open: true });
        }
      }}
    >
      {cells}
      {addMenu && plus && !drag && (
        <Box style={area({ ...plus, width: 1, height: 1 })}>
          <Menu opened={plus.open} onChange={(open) => !open && setPlus(null)} position="bottom-start">
            <Menu.Target>
              {/* The grid takes its click. It isn't reached with Tab, since Add does the same. */}
              <ActionIcon variant="light" w="100%" h="100%" miw={0} mih={0} tabIndex={-1} aria-label="Add here">
                +
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>{addMenu(plus)}</Menu.Dropdown>
          </Menu>
        </Box>
      )}
      {dragged && (
        <Box
          aria-hidden
          data-testid="landing-shadow"
          style={{
            ...area(dragged.place),
            borderRadius: 'var(--mantine-radius-default)',
            border: '2px dashed var(--mantine-primary-color-filled)',
            background: 'var(--mantine-primary-color-light)',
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
          <Box key={item.id} data-grid-item miw={0} mih={0} pos="relative" style={{ ...area(item.place), ...follow }}>
            {children(item, handles(item))}
          </Box>
        );
      })}
    </Box>
  );
}
