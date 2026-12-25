import { rowHeights, splits } from './documentSlice';

/** Where a block of the document is on the page, as a drag finds it, with how many figures a row shows. */
export interface BlockBox {
  top: number;
  bottom: number;
  left: number;
  right: number;
  row?: { id: string; figures: number };
}

export type Side = 'left' | 'right';

/**
 * Where a dragged figure goes: beside the figure in a row with room, or to the
 * other side of its own, or between two blocks, in a row of its own there. The
 * index is the block it goes before, or the number of blocks for the end.
 */
export type Landing = { kind: 'beside'; rowId: string; side: Side } | { kind: 'between'; index: number };

/** How far in from either side of a row a figure lands beside its figure, rather than above or below the row. */
export const besideEdge = 0.3;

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
 * point. Near a side of a row with room, it goes beside the figure there, or
 * over its own row, swaps with the figure beside it. Anywhere else it goes
 * between the blocks it's nearest, in a row of its own. Null where it would
 * stay as it is.
 */
export function landing(
  blocks: BlockBox[],
  from: { rowId: string; index: number },
  point: { x: number; y: number },
): Landing | null {
  const own = blocks.findIndex((b) => b.row?.id === from.rowId);
  const alone = own >= 0 && blocks[own]!.row!.figures === 1;
  const over = blocks.find((b) => point.y >= b.top && point.y <= b.bottom && point.x >= b.left && point.x <= b.right);
  if (over?.row) {
    const edge = (over.right - over.left) * besideEdge;
    const side: Side | null = point.x <= over.left + edge ? 'left' : point.x >= over.right - edge ? 'right' : null;
    if (side && over.row.id === from.rowId) {
      const now: Side = from.index === 0 ? 'left' : 'right';
      if (over.row.figures === 2 && side !== now) {
        return { kind: 'beside', rowId: over.row.id, side };
      }
      if (alone) {
        return null;
      }
    } else if (side && over.row.figures < 2) {
      return { kind: 'beside', rowId: over.row.id, side };
    }
  }
  const index = blocks.filter((b) => (b.top + b.bottom) / 2 < point.y).length;
  // A figure alone in its row, let go just above or below it, stays where it is.
  if (alone && (index === own || index === own + 1)) {
    return null;
  }
  return { kind: 'between', index };
}
