import { describe, expect, test } from 'vitest';

import { heightFrom, landing, nextHeight, nextSplit, splitFrom, type BlockBox } from './rows';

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
  // A row with one chart, a line of text, a row with two, and another with one.
  const blocks: BlockBox[] = [
    { top: 0, bottom: 400, left: 0, right: 1000, row: { id: 'one', figures: 1 } },
    { top: 420, bottom: 440, left: 160, right: 840 },
    { top: 460, bottom: 860, left: 0, right: 1000, row: { id: 'two', figures: 2 } },
    { top: 880, bottom: 1280, left: 0, right: 1000, row: { id: 'three', figures: 1 } },
  ];

  test('near a side of a row with room, a figure lands beside the one there', () => {
    expect(landing(blocks, { rowId: 'two', index: 1 }, { x: 100, y: 200 })).toEqual({
      kind: 'beside',
      rowId: 'one',
      side: 'left',
    });
    expect(landing(blocks, { rowId: 'one', index: 0 }, { x: 900, y: 1000 })).toEqual({
      kind: 'beside',
      rowId: 'three',
      side: 'right',
    });
  });

  test('in its own row, a figure swaps with the one beside it', () => {
    expect(landing(blocks, { rowId: 'two', index: 0 }, { x: 900, y: 700 })).toEqual({
      kind: 'beside',
      rowId: 'two',
      side: 'right',
    });
    expect(landing(blocks, { rowId: 'two', index: 1 }, { x: 100, y: 700 })).toEqual({
      kind: 'beside',
      rowId: 'two',
      side: 'left',
    });
  });

  test('elsewhere, it lands between the blocks it is nearest, in a row of its own', () => {
    // Over the middle of a row, or of a full one, it's above or below the row.
    expect(landing(blocks, { rowId: 'one', index: 0 }, { x: 500, y: 1200 })).toEqual({ kind: 'between', index: 4 });
    expect(landing(blocks, { rowId: 'three', index: 0 }, { x: 100, y: 500 })).toEqual({ kind: 'between', index: 2 });
    expect(landing(blocks, { rowId: 'three', index: 0 }, { x: 500, y: 100 })).toEqual({ kind: 'between', index: 0 });
    // Out of its row of two, just below it.
    expect(landing(blocks, { rowId: 'two', index: 0 }, { x: 500, y: 870 })).toEqual({ kind: 'between', index: 3 });
  });

  test('a figure alone in its row stays, let go over it or just above or below it', () => {
    expect(landing(blocks, { rowId: 'one', index: 0 }, { x: 900, y: 200 })).toBeNull();
    expect(landing(blocks, { rowId: 'one', index: 0 }, { x: 500, y: 300 })).toBeNull();
    expect(landing(blocks, { rowId: 'three', index: 0 }, { x: 500, y: 870 })).toBeNull();
    expect(landing(blocks, { rowId: 'two', index: 0 }, { x: 100, y: 700 })).toEqual({ kind: 'between', index: 3 });
  });
});
