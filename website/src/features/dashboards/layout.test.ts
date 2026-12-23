import { expect, test } from 'vitest';

import {
  arrange,
  clampPlace,
  floatUp,
  overlaps,
  placeAt,
  placeAtBottom,
  readingOrder,
  rowHeight,
  rowsUsed,
  type Placed,
} from './layout';

const at = (id: string, column: number, row: number, width: number, height: number): Placed => ({
  id,
  place: { column, row, width, height },
});

test('touching edges isn’t overlapping', () => {
  expect(overlaps(at('a', 0, 0, 16, 8).place, at('b', 16, 0, 16, 8).place)).toBe(false);
  expect(overlaps(at('a', 0, 0, 16, 8).place, at('b', 0, 8, 16, 8).place)).toBe(false);
  expect(overlaps(at('a', 0, 0, 16, 8).place, at('b', 14, 6, 8, 8).place)).toBe(true);
});

test('charts float up into empty rows, and stop at the chart above', () => {
  const placed = floatUp([at('low', 0, 20, 16, 8), at('top', 0, 4, 32, 6), at('side', 16, 18, 16, 4)]);
  expect(placed).toEqual([at('low', 0, 6, 16, 8), at('top', 0, 0, 32, 6), at('side', 16, 6, 16, 4)]);
});

test('a chart beside a short one floats past it', () => {
  // "right" sits under nothing in its own columns.
  expect(floatUp([at('left', 0, 0, 16, 4), at('right', 16, 10, 16, 4)])).toEqual([
    at('left', 0, 0, 16, 4),
    at('right', 16, 0, 16, 4),
  ]);
});

test('overlapping charts are pulled apart, the later one going below', () => {
  expect(floatUp([at('a', 0, 0, 16, 8), at('b', 8, 4, 16, 8)])).toEqual([at('a', 0, 0, 16, 8), at('b', 8, 8, 16, 8)]);
});

test('a settled layout stays the same object', () => {
  const items = [at('a', 0, 0, 16, 8), at('b', 16, 0, 16, 8)];
  const placed = floatUp(items);
  expect(placed[0]).toBe(items[0]);
  expect(placed[1]).toBe(items[1]);
});

test('reading order is top to bottom, then left to right', () => {
  const order = readingOrder([at('c', 0, 8, 8, 4), at('b', 16, 0, 8, 4), at('a', 0, 0, 8, 4)]);
  expect(order.map((item) => item.id)).toEqual(['a', 'b', 'c']);
});

test('rows follow the column width, between 16 and 32 pixels', () => {
  // 32 columns with 31 gaps of 8 pixels.
  expect(rowHeight(1200)).toBe(30);
  expect(rowHeight(400)).toBe(16);
  expect(rowHeight(4000)).toBe(32);
  expect(rowsUsed([at('a', 0, 6, 8, 10), at('b', 8, 0, 8, 4)])).toBe(16);
  expect(rowsUsed([])).toBe(0);
});

test('places are kept on the grid and within the size limits', () => {
  expect(clampPlace({ column: 28, row: -4, width: 16, height: 80 })).toEqual({
    column: 16,
    row: 0,
    width: 16,
    height: 48,
  });
  expect(clampPlace({ column: -2, row: 6.4, width: 2, height: 2 })).toEqual({ column: 0, row: 6, width: 4, height: 4 });
  expect(clampPlace({ column: 0, row: 0, width: 60, height: 8 })).toEqual({ column: 0, row: 0, width: 32, height: 8 });
});

test('moving a chart onto another pushes it down, and the rest float up', () => {
  const items = [at('a', 0, 0, 16, 8), at('b', 16, 0, 16, 8), at('c', 0, 8, 32, 4)];
  // a moves onto b, which goes below it. c, across the whole width, stays below both.
  expect(arrange(items, 'a', { column: 16, row: 0, width: 16, height: 8 })).toEqual([
    at('a', 16, 0, 16, 8),
    at('b', 16, 8, 16, 8),
    at('c', 0, 16, 32, 4),
  ]);
});

test('a chart moved into empty space floats up, and a move down past another swaps them', () => {
  const items = [at('a', 0, 0, 32, 6), at('b', 0, 6, 32, 6)];
  expect(arrange(items, 'a', { column: 0, row: 8, width: 32, height: 6 })).toEqual([
    at('a', 0, 0, 32, 6),
    at('b', 0, 6, 32, 6),
  ]);
  expect(arrange(items, 'b', { column: 0, row: 0, width: 32, height: 6 })).toEqual([
    at('a', 0, 6, 32, 6),
    at('b', 0, 0, 32, 6),
  ]);
});

test('resizing pushes what it grows over down, and never overlaps', () => {
  const items = [at('a', 0, 0, 16, 8), at('b', 16, 0, 16, 8), at('c', 0, 8, 16, 4)];
  const grown = arrange(items, 'a', { column: 0, row: 0, width: 24, height: 12 });
  // b and c both go below a, side by side.
  expect(grown).toEqual([at('a', 0, 0, 24, 12), at('b', 16, 12, 16, 8), at('c', 0, 12, 16, 4)]);
  for (const x of grown) {
    for (const y of grown) {
      expect(x === y || !overlaps(x.place, y.place)).toBe(true);
    }
  }
});

test('a new chart goes at the bottom, at the left', () => {
  expect(placeAtBottom([at('a', 0, 0, 16, 8), at('b', 16, 0, 16, 14)], 16, 12)).toEqual({
    column: 0,
    row: 14,
    width: 16,
    height: 12,
  });
});

test('text can be shorter than a chart, and keeps its least height when it moves', () => {
  const items = [
    { id: 'text', place: { column: 0, row: 0, width: 32, height: 2 }, minHeight: 2 },
    { id: 'chart', place: { column: 0, row: 2, width: 16, height: 6 } },
  ];
  const height = (id: string, to: number) => {
    const item = items.find((i) => i.id === id)!;
    return arrange(items, id, { ...item.place, height: to }).find((i) => i.id === id)!.place.height;
  };
  expect([height('text', 1), height('text', 3), height('chart', 2)]).toEqual([2, 3, 4]);
});

test('something new goes where it was added, narrowed to the room beside it', () => {
  const size = { width: 16, height: 12 };
  const place = (items: Placed[], column: number, row: number) => placeAt(items, { column, row }, size);
  expect(place([], 5, 3)).toEqual({ column: 5, row: 3, width: 16, height: 12 });
  // Narrowed by the grid's edge, and by what's beside it.
  expect(place([], 22, 0)).toEqual({ column: 22, row: 0, width: 10, height: 12 });
  const sides = [at('a', 0, 0, 8, 6), at('b', 18, 0, 14, 6), at('below', 8, 4, 10, 6)];
  expect(place(sides, 9, 0)).toEqual({ column: 9, row: 0, width: 9, height: 12 });
  // With under 4 boxes to its right, it starts further left.
  expect(place(sides, 17, 0)).toEqual({ column: 14, row: 0, width: 4, height: 12 });
  expect(place([], 31, 0)).toEqual({ column: 28, row: 0, width: 4, height: 12 });
  // On something, off the grid, or in a gap too narrow for anything.
  expect(place(sides, 0, 0)).toBeNull();
  expect(place([], 32, 0)).toBeNull();
  expect(place([at('a', 0, 0, 15, 4), at('b', 18, 0, 14, 4)], 16, 1)).toBeNull();
});
