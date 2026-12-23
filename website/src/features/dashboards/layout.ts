/*
 * The dashboard grid: 32 columns wide, as many rows as it needs. Places are
 * counted in grid boxes. These rules are pure, so the grid only draws what
 * they say.
 */

export const columns = 32;
export const minWidth = 4;
/** A chart's least height. */
export const minHeight = 4;
export const maxHeight = 48;
/** The gap between boxes, in pixels. */
export const gap = 8;
/** Below this width, in pixels, charts stack in one column. */
export const stackBelow = 768;

export interface Place {
  column: number;
  row: number;
  width: number;
  height: number;
}

export interface Placed {
  id: string;
  place: Place;
  /** Its least height, if it isn't a chart's. */
  minHeight?: number;
}

/** Whether two places share any grid box. Touching edges don't. */
export function overlaps(a: Place, b: Place): boolean {
  return (
    a.column < b.column + b.width &&
    b.column < a.column + a.width &&
    a.row < b.row + b.height &&
    b.row < a.row + a.height
  );
}

/** Top to bottom, then left to right: the order to read, and to stack in. */
export function readingOrder<T extends Placed>(items: T[]): T[] {
  return [...items].sort((a, b) => a.place.row - b.place.row || a.place.column - b.place.column);
}

/**
 * Moves each chart up as far as it goes without covering another, so there are
 * no empty rows above a chart. Charts higher up settle first.
 */
export function floatUp<T extends Placed>(items: T[]): T[] {
  const settled: T[] = [];
  for (const item of readingOrder(items)) {
    let row = item.place.row;
    while (row > 0 && !settled.some((other) => overlaps({ ...item.place, row: row - 1 }, other.place))) {
      row -= 1;
    }
    // Something overlapping from the start goes below what it covers.
    while (settled.some((other) => overlaps({ ...item.place, row }, other.place))) {
      row += 1;
    }
    settled.push(row === item.place.row ? item : { ...item, place: { ...item.place, row } });
  }
  // Callers keep their own order.
  return items.map((item) => settled.find((s) => s.id === item.id)!);
}

/** The number of rows the charts take. */
export function rowsUsed(items: Placed[]): number {
  return Math.max(0, ...items.map(({ place }) => place.row + place.height));
}

/**
 * A row's height, in pixels, for a grid this wide. It follows a column's width,
 * so charts keep their shape, within limits so they never get squat or tiny.
 */
export function rowHeight(gridWidth: number): number {
  const column = (gridWidth - gap * (columns - 1)) / columns;
  return Math.round(Math.min(32, Math.max(16, column)));
}

/** A chart's height in pixels, gaps between its rows included. */
export function pixelHeight(height: number, row: number): number {
  return height * row + (height - 1) * gap;
}

/** The nearest place on the grid: inside its columns, and within the size limits. */
export function clampPlace({ column, row, width, height }: Place, least = minHeight): Place {
  const w = Math.min(columns, Math.max(minWidth, Math.round(width)));
  return {
    width: w,
    height: Math.min(maxHeight, Math.max(least, Math.round(height))),
    column: Math.min(columns - w, Math.max(0, Math.round(column))),
    row: Math.max(0, Math.round(row)),
  };
}

/**
 * Puts one chart in a new place. Charts it would cover are pushed down below
 * it, those they'd cover in turn are pushed below them, and then everything
 * floats up.
 */
export function arrange<T extends Placed>(items: T[], id: string, place: Place): T[] {
  const moved = items.find((item) => item.id === id);
  if (!moved) {
    return items;
  }
  const target = clampPlace(place, moved.minHeight);
  const settled: T[] = [{ ...moved, place: target }];
  for (const item of readingOrder(items.filter((other) => other.id !== id))) {
    let row = item.place.row;
    for (;;) {
      const blocker = settled.find((other) => overlaps({ ...item.place, row }, other.place));
      if (!blocker) {
        break;
      }
      row = blocker.place.row + blocker.place.height;
    }
    settled.push(row === item.place.row ? item : { ...item, place: { ...item.place, row } });
  }
  const floated = floatUp(settled);
  return items.map((item) => floated.find((s) => s.id === item.id)!);
}

/** Where something new of this size goes: at the bottom, at the left. */
export function placeAtBottom(items: Placed[], width: number, height: number, least = minHeight): Place {
  return clampPlace({ column: 0, row: rowsUsed(items), width, height }, least);
}

/** One box of the grid. */
export interface GridBox {
  column: number;
  row: number;
}

/**
 * Where something new goes when it's added from an empty box: its top left
 * corner there, narrowed to the room to its right, so that nothing beside it
 * is pushed aside. With too little room, it starts further left. Null if the
 * box isn't empty, or the gap it's in is too narrow for anything.
 */
export function placeAt(
  items: Placed[],
  { column, row }: GridBox,
  { width, height }: { width: number; height: number },
): Place | null {
  if (column < 0 || column >= columns || row < 0) {
    return null;
  }
  // The empty stretch of the box's row that the box is in.
  let left = 0;
  let right = columns;
  for (const { place } of items) {
    if (row < place.row || row >= place.row + place.height) {
      continue;
    }
    const end = place.column + place.width;
    if (end <= column) {
      left = Math.max(left, end);
    } else if (place.column > column) {
      right = Math.min(right, place.column);
    } else {
      return null;
    }
  }
  if (right - left < minWidth) {
    return null;
  }
  const start = Math.min(column, right - minWidth);
  return { column: start, row, width: Math.min(width, right - start), height };
}
