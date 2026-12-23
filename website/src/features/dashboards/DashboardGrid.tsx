import { ActionIcon, Box, Menu, Stack } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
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
  /** Draws an item. Keep it the same function while nothing it uses changes: each item is drawn again when it changes. */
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

/** How far to scroll the page each frame, with the pointer dragging at this height. */
function scrollSpeed(py: number): number {
  const bottom = window.innerHeight - scrollEdge;
  const top = headerHeight + scrollEdge;
  const past = py > bottom ? py - bottom : py < top ? py - top : 0;
  return Math.round((Math.max(-scrollEdge, Math.min(scrollEdge, past)) / scrollEdge) * 16);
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
 * The grid's width, for its `ref`. useElementSize alone knows it only a frame
 * or two after the grid is first shown, at a guessed size, so the dashboard
 * would jump. Measured as it's added to the page, it's right from the start.
 */
function useGridWidth() {
  const { ref: watch, width: watched } = useElementSize<HTMLDivElement>();
  const [first, setFirst] = useState(0);
  const ref = useCallback(
    (grid: HTMLDivElement | null) => {
      watch(grid);
      if (grid) {
        setFirst(grid.getBoundingClientRect().width);
      }
    },
    [watch],
  );
  return { ref, width: watched || first };
}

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
  const { ref, width } = useGridWidth();
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The empty box with the plus sign, which stays there while its menu is open. */
  const [plus, setPlus] = useState<(GridBox & { open: boolean }) | null>(null);
  // Whether a press on the grid only closes the menu, or stops writing.
  const pressCloses = useRef(false);
  // Which way the page scrolls while dragging, and how fast.
  const speed = drag ? scrollSpeed(drag.py) : 0;

  // Near the window's top or bottom, the page scrolls while dragging, faster nearer the edge,
  // so a chart can be moved or stretched past what fits on the screen.
  useEffect(() => {
    if (speed === 0) {
      return;
    }
    let frame = 0;
    const step = () => {
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (speed > 0 ? window.scrollY < room : window.scrollY > 0) {
        window.scrollBy(0, speed);
        // From the drag's own pointer, which a newer move may have changed since this frame began.
        setDrag((d) => d && moved(d, d.px, d.py));
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [speed]);
  // Where nothing has a size, as in the website's own tests, it's laid out as a grid.
  const stacked = width > 0 && width < stackBelow;
  const row = rowHeight(width || 1040);
  const columnStep = ((width || 1040) + gap) / columns;
  const rowStep = row + gap;

  // Laid out again only when the dragged box reaches another place, not each time the pointer moves.
  const dragId = drag?.id;
  const target = drag && snap(drag, columnStep, rowStep);
  const { column, row: top, width: across, height: down } = target ?? { column: 0, row: 0, width: 0, height: 0 };
  const placed = useMemo(
    () => (dragId === undefined ? floatUp(items) : arrange(items, dragId, { column, row: top, width: across, height: down })),
    [items, dragId, column, top, across, down],
  );

  // What the handles need as it is now. They're the same functions throughout, so a drag or a
  // change to one item doesn't draw the others again.
  const now = useRef({ drag, onPlace, columnStep, rowStep });
  useLayoutEffect(() => {
    now.current = { drag, onPlace, columnStep, rowStep };
  });
  const [controls] = useState<Controls>(() => ({
    start: (item, kind, event) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const { clientX: x, clientY: y } = event;
      setDrag({ id: item.id, kind, start: item.place, x, y, dx: 0, dy: 0, scroll: window.scrollY, px: x, py: y });
    },
    move: (item, event) => {
      const { clientX, clientY } = event;
      setDrag((d) => (d && d.id === item.id ? moved(d, clientX, clientY) : d));
    },
    drop: (item, event) => {
      const { drag: d, onPlace: place, columnStep: c, rowStep: r } = now.current;
      if (d?.id === item.id) {
        place?.(item.id, snap(moved(d, event.clientX, event.clientY), c, r));
      }
      setDrag(null);
    },
    cancel: () => setDrag(null),
    key: (item, kind, event) => {
      const step = keySteps[event.key];
      if (!step) {
        return;
      }
      event.preventDefault();
      const [x, y] = step;
      const { place } = item;
      now.current.onPlace?.(
        item.id,
        kind === 'move'
          ? { ...place, column: place.column + x, row: place.row + y }
          : { ...place, width: place.width + x, height: place.height + y },
      );
    },
  }));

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

  if (stacked) {
    return (
      <Stack ref={ref} gap={gap}>
        {readingOrder(placed).map((item) => (
          <Box key={item.id} h={fitsContent?.(item) ? undefined : pixelHeight(item.place.height, 20)}>
            <Contents item={item} controls={null} dragging={false} draw={children} />
          </Box>
        ))}
      </Stack>
    );
  }

  const dragged = drag && placed.find((item) => item.id === drag.id);
  // In edit mode, each cell has a faint outline, with empty rows below the charts to drag them into.
  const cellRows = onPlace ? (items.length === 0 ? emptyRows : rowsUsed(placed) + roomBelow) : 0;

  return (
    <Box
      ref={ref}
      style={{
        display: 'grid',
        position: 'relative',
        minHeight: cellRows > 0 ? pixelHeight(cellRows, row) : undefined,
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
      {cellRows > 0 && <Cells rows={cellRows} columnStep={columnStep} rowStep={rowStep} />}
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
      {placed.map((item, i) => {
        // The dragged box follows the pointer, from where it started.
        let style = area(item.place);
        if (drag?.id === item.id) {
          const { start } = drag;
          style =
            drag.kind === 'move'
              ? {
                  ...style,
                  transform: `translate(${(start.column - item.place.column) * columnStep + drag.dx}px, ${(start.row - item.place.row) * rowStep + drag.dy}px)`,
                }
              : {
                  ...area(start),
                  width: Math.max(2 * columnStep - gap, start.width * columnStep - gap + drag.dx),
                  height: Math.max(2 * rowStep - gap, start.height * rowStep - gap + drag.dy),
                };
          style = { ...style, zIndex: 2, opacity: 0.9 };
        }
        return (
          <Box key={item.id} data-grid-item miw={0} mih={0} pos="relative" style={style}>
            {/* As it was before the layout moved it, so it's drawn again only when it changes itself. */}
            <Contents
              item={items[i]!}
              controls={onPlace ? controls : null}
              dragging={drag?.id === item.id}
              draw={children}
            />
          </Box>
        );
      })}
    </Box>
  );
}

const area = ({ column, row, width, height }: Place): CSSProperties => ({
  gridColumn: `${column + 1} / span ${width}`,
  gridRow: `${row + 1} / span ${height}`,
});

/** What the grid does for the items' handles. */
interface Controls {
  start: (item: Placed, kind: Drag['kind'], event: PointerEvent<HTMLElement>) => void;
  move: (item: Placed, event: PointerEvent<HTMLElement>) => void;
  drop: (item: Placed, event: PointerEvent<HTMLElement>) => void;
  cancel: () => void;
  key: (item: Placed, kind: Drag['kind'], event: KeyboardEvent<HTMLElement>) => void;
}

interface ContentsProps<T extends Placed> {
  item: T;
  /** Null if it can't be moved now. */
  controls: Controls | null;
  dragging: boolean;
  draw: Props<T>['children'];
}

/** What's in an item's box. Drawing it can be slow, so it's drawn only when something it shows changes. */
const Contents = memo(function Contents<T extends Placed>({ item, controls, dragging, draw }: ContentsProps<T>) {
  const make = (kind: Drag['kind'], { start, move, drop, cancel, key }: Controls): HandleProps => ({
    onPointerDown: (event) => start(item, kind, event),
    onPointerMove: (event) => move(item, event),
    onPointerUp: (event) => drop(item, event),
    onPointerCancel: cancel,
    onKeyDown: (event) => key(item, kind, event),
    style: { touchAction: 'none', cursor: kind === 'move' ? (dragging ? 'grabbing' : 'grab') : 'nwse-resize' },
  });
  return draw(item, controls && { move: make('move', controls), resize: make('resize', controls), dragging });
}) as <T extends Placed>(props: ContentsProps<T>) => ReactNode;

/**
 * The outlines of the grid's cells, behind everything. It's one repeated
 * picture: a long dashboard has thousands of cells, and an element for each
 * made every change slow.
 */
const Cells = memo(function Cells({ rows, columnStep, rowStep }: { rows: number; columnStep: number; rowStep: number }) {
  const id = useId();
  return (
    <svg
      aria-hidden
      data-testid="grid-cells"
      data-rows={rows}
      width="100%"
      height="100%"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
    >
      <pattern id={id} width={columnStep} height={rowStep} patternUnits="userSpaceOnUse">
        <rect
          x={0.5}
          y={0.5}
          width={columnStep - gap - 1}
          height={rowStep - gap - 1}
          rx={4}
          fill="none"
          stroke="var(--mantine-color-default-border)"
          strokeDasharray="3 3"
        />
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
});
