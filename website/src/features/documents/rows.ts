import { rowHeights, splits } from './documentSlice';

/** Where a figure's row is on the page, as a drag finds it. */
export interface RowBox {
  id: string;
  /** How many figures it holds. */
  figures: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export type Side = 'left' | 'right';

/** Where a dragged figure goes: beside the figure in a row with room, or to the other side of its own. */
export interface Landing {
  rowId: string;
  side: Side;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The split a pointer at x makes in a row from left, width wide: the nearest twelfth, from a quarter to three quarters. */
export function splitFrom(x: number, left: number, width: number): number {
  if (width <= 0) {
    return splits.start;
  }
  return clamp(Math.round((12 * (x - left)) / width), splits.min, splits.max);
}

/** A row's height after its bottom edge was dragged dy from where it started: the nearest step of 40px, from 200px to 800px. */
export function heightFrom(start: number, dy: number): number {
  const { min, max, step } = rowHeights;
  return clamp(Math.round((start + dy) / step) * step, min, max);
}

/** A split or a height one step on, as an arrow key moves it. */
export const nextSplit = (split: number, by: -1 | 1) => clamp(split + by, splits.min, splits.max);
export const nextHeight = (height: number, by: -1 | 1) =>
  clamp(height + by * rowHeights.step, rowHeights.min, rowHeights.max);

/**
 * Where a figure dragged from its row, at index, lands when let go at the
 * point: on the side of the row it's over that's nearer, if that row has room.
 * Over its own row, it can only swap with the figure beside it. Anywhere else,
 * it stays where it was.
 */
export function landing(
  rows: RowBox[],
  from: { rowId: string; index: number },
  point: { x: number; y: number },
): Landing | null {
  const over = rows.find((r) => point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom);
  if (!over) {
    return null;
  }
  const side: Side = point.x < (over.left + over.right) / 2 ? 'left' : 'right';
  if (over.id === from.rowId) {
    const now: Side = from.index === 0 ? 'left' : 'right';
    return over.figures === 2 && side !== now ? { rowId: over.id, side } : null;
  }
  return over.figures < 2 ? { rowId: over.id, side } : null;
}
