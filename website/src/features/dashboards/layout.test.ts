import { expect, test } from 'vitest';

import { floatUp, overlaps, readingOrder, rowHeight, rowsUsed, type Placed } from './layout';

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
