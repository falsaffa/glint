import { expect, test } from 'vitest';

import {
  arrange,
  clampPlace,
  floatUp,
  overlaps,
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
  expect(overlaps(at('a', 0, 0, 8, 4).place, at('b', 8, 0, 8, 4).place)).toBe(false);
  expect(overlaps(at('a', 0, 0, 8, 4).place, at('b', 0, 4, 8, 4).place)).toBe(false);
  expect(overlaps(at('a', 0, 0, 8, 4).place, at('b', 7, 3, 4, 4).place)).toBe(true);
});

test('charts float up into empty rows, and stop at the chart above', () => {
  const placed = floatUp([at('low', 0, 10, 8, 4), at('top', 0, 2, 16, 3), at('side', 8, 9, 8, 2)]);
  expect(placed).toEqual([at('low', 0, 3, 8, 4), at('top', 0, 0, 16, 3), at('side', 8, 3, 8, 2)]);
});

test('a chart beside a short one floats past it', () => {
  // "right" sits under nothing in its own columns.
  expect(floatUp([at('left', 0, 0, 8, 2), at('right', 8, 5, 8, 2)])).toEqual([
    at('left', 0, 0, 8, 2),
    at('right', 8, 0, 8, 2),
  ]);
});

test('overlapping charts are pulled apart, the later one going below', () => {
  expect(floatUp([at('a', 0, 0, 8, 4), at('b', 4, 2, 8, 4)])).toEqual([at('a', 0, 0, 8, 4), at('b', 4, 4, 8, 4)]);
});

test('a settled layout stays the same object', () => {
  const items = [at('a', 0, 0, 8, 4), at('b', 8, 0, 8, 4)];
  const placed = floatUp(items);
  expect(placed[0]).toBe(items[0]);
  expect(placed[1]).toBe(items[1]);
});

test('reading order is top to bottom, then left to right', () => {
  const order = readingOrder([at('c', 0, 4, 4, 2), at('b', 8, 0, 4, 2), at('a', 0, 0, 4, 2)]);
  expect(order.map((item) => item.id)).toEqual(['a', 'b', 'c']);
});

test('rows follow the column width, between 32 and 64 pixels', () => {
  // 16 columns with 15 gaps of 16 pixels.
  expect(rowHeight(1040)).toBe(50);
  expect(rowHeight(400)).toBe(32);
  expect(rowHeight(4000)).toBe(64);
  expect(rowsUsed([at('a', 0, 3, 4, 5), at('b', 4, 0, 4, 2)])).toBe(8);
  expect(rowsUsed([])).toBe(0);
});

test('places are kept on the grid and within the size limits', () => {
  expect(clampPlace({ column: 14, row: -2, width: 8, height: 40 })).toEqual({
    column: 8,
    row: 0,
    width: 8,
    height: 24,
  });
  expect(clampPlace({ column: -1, row: 3.4, width: 1, height: 1 })).toEqual({ column: 0, row: 3, width: 2, height: 2 });
  expect(clampPlace({ column: 0, row: 0, width: 30, height: 4 })).toEqual({ column: 0, row: 0, width: 16, height: 4 });
});

test('moving a chart onto another pushes it down, and the rest float up', () => {
  const items = [at('a', 0, 0, 8, 4), at('b', 8, 0, 8, 4), at('c', 0, 4, 16, 2)];
  // a moves onto b, which goes below it. c, across the whole width, stays below both.
  expect(arrange(items, 'a', { column: 8, row: 0, width: 8, height: 4 })).toEqual([
    at('a', 8, 0, 8, 4),
    at('b', 8, 4, 8, 4),
    at('c', 0, 8, 16, 2),
  ]);
});

test('a chart moved into empty space floats up, and a move down past another swaps them', () => {
  const items = [at('a', 0, 0, 16, 3), at('b', 0, 3, 16, 3)];
  expect(arrange(items, 'a', { column: 0, row: 4, width: 16, height: 3 })).toEqual([
    at('a', 0, 0, 16, 3),
    at('b', 0, 3, 16, 3),
  ]);
  expect(arrange(items, 'b', { column: 0, row: 0, width: 16, height: 3 })).toEqual([
    at('a', 0, 3, 16, 3),
    at('b', 0, 0, 16, 3),
  ]);
});

test('resizing pushes what it grows over down, and never overlaps', () => {
  const items = [at('a', 0, 0, 8, 4), at('b', 8, 0, 8, 4), at('c', 0, 4, 8, 2)];
  const grown = arrange(items, 'a', { column: 0, row: 0, width: 12, height: 6 });
  // b and c both go below a, side by side.
  expect(grown).toEqual([at('a', 0, 0, 12, 6), at('b', 8, 6, 8, 4), at('c', 0, 6, 8, 2)]);
  for (const x of grown) {
    for (const y of grown) {
      expect(x === y || !overlaps(x.place, y.place)).toBe(true);
    }
  }
});

test('a new chart goes at the bottom, at the left', () => {
  expect(placeAtBottom([at('a', 0, 0, 8, 4), at('b', 8, 0, 8, 7)], 8, 6)).toEqual({
    column: 0,
    row: 7,
    width: 8,
    height: 6,
  });
});
