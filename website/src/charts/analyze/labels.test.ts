import { expect, test } from 'vitest';

import { placeEndLabels } from './labels';

const at = (...tops: number[]) => tops.map((top) => ({ top, width: 100 }));

test('labels go at the right end, or at the left if the right is taken there', () => {
  expect(placeEndLabels(at(50, 55, 120), { width: 600, height: 200 }, 18)).toEqual([
    { side: 'right', top: 50 },
    { side: 'left', top: 55 },
    { side: 'right', top: 120 },
  ]);
});

test('on a narrow plot, close ones move apart evenly, in the order of their lines', () => {
  expect(placeEndLabels(at(54, 50), { width: 200, height: 200 }, 18)).toEqual([
    { side: 'right', top: 61 },
    { side: 'right', top: 43 },
  ]);
});

test('none go past the edges', () => {
  expect(placeEndLabels(at(-10, 195, 190), { width: 200, height: 200 }, 18).map((label) => label!.top)).toEqual([0, 182, 164]);
});

test('the first ones stay when there isn’t room for all', () => {
  const placed = placeEndLabels(at(10, 20, 30, 40), { width: 200, height: 40 }, 18);
  expect(placed.map((label) => label?.top ?? null)).toEqual([expect.any(Number), expect.any(Number), null, null]);
});
