import { describe, expect, test } from 'vitest';

import { heightFrom, landing, nextHeight, nextSplit, splitFrom, type RowBox } from './rows';

describe('splitFrom', () => {
  test('the split is the nearest twelfth to the pointer', () => {
    expect(splitFrom(500, 0, 1200)).toBe(5);
    expect(splitFrom(560, 0, 1200)).toBe(6);
    expect(splitFrom(400 + 100, 100, 1200)).toBe(4);
  });
  test('it goes from a quarter to three quarters', () => {
    expect(splitFrom(0, 0, 1200)).toBe(3);
    expect(splitFrom(-500, 0, 1200)).toBe(3);
    expect(splitFrom(1200, 0, 1200)).toBe(9);
    expect(splitFrom(5000, 0, 1200)).toBe(9);
  });
  test('a row with no width keeps half and half', () => {
    expect(splitFrom(10, 0, 0)).toBe(6);
  });
});

describe('heightFrom', () => {
  test('the height goes in steps of 40px', () => {
    expect(heightFrom(360, 0)).toBe(360);
    expect(heightFrom(360, 19)).toBe(360);
    expect(heightFrom(360, 21)).toBe(400);
    expect(heightFrom(360, -61)).toBe(280);
  });
  test('it stays from 200px to 800px', () => {
    expect(heightFrom(360, -1000)).toBe(200);
    expect(heightFrom(360, 1000)).toBe(800);
  });
});

test('the arrow keys move a step, and no further than the ends', () => {
  expect(nextSplit(6, 1)).toBe(7);
  expect(nextSplit(9, 1)).toBe(9);
  expect(nextSplit(3, -1)).toBe(3);
  expect(nextHeight(360, 1)).toBe(400);
  expect(nextHeight(800, 1)).toBe(800);
  expect(nextHeight(200, -1)).toBe(200);
});

describe('landing', () => {
  const rows: RowBox[] = [
    { id: 'one', figures: 1, left: 0, right: 1000, top: 0, bottom: 400 },
    { id: 'two', figures: 2, left: 0, right: 1000, top: 500, bottom: 900 },
    { id: 'three', figures: 1, left: 0, right: 1000, top: 1000, bottom: 1400 },
  ];

  test('a figure lands beside the one in a row with room, on the nearer side', () => {
    expect(landing(rows, { rowId: 'two', index: 1 }, { x: 100, y: 200 })).toEqual({ rowId: 'one', side: 'left' });
    expect(landing(rows, { rowId: 'two', index: 0 }, { x: 900, y: 1200 })).toEqual({ rowId: 'three', side: 'right' });
    expect(landing(rows, { rowId: 'one', index: 0 }, { x: 600, y: 1001 })).toEqual({ rowId: 'three', side: 'right' });
  });

  test('a row with two figures has no room', () => {
    expect(landing(rows, { rowId: 'one', index: 0 }, { x: 100, y: 700 })).toBeNull();
  });

  test('in its own row, a figure swaps with the one beside it, and nothing else', () => {
    expect(landing(rows, { rowId: 'two', index: 0 }, { x: 900, y: 700 })).toEqual({ rowId: 'two', side: 'right' });
    expect(landing(rows, { rowId: 'two', index: 1 }, { x: 100, y: 700 })).toEqual({ rowId: 'two', side: 'left' });
    expect(landing(rows, { rowId: 'two', index: 0 }, { x: 100, y: 700 })).toBeNull();
    expect(landing(rows, { rowId: 'one', index: 0 }, { x: 900, y: 200 })).toBeNull();
  });

  test('anywhere but a row, it stays where it was', () => {
    expect(landing(rows, { rowId: 'one', index: 0 }, { x: 500, y: 450 })).toBeNull();
    expect(landing(rows, { rowId: 'one', index: 0 }, { x: 1100, y: 1200 })).toBeNull();
  });
});
