import { describe, expect, test } from 'vitest';

import { average, countValues, decimalsOf, makeBars, percentile, placeLabels, type Bins } from './distribution';
import { orderRows } from './samples/orders';

const counted = (values: number[]) => countValues(values.map((value) => ({ value, count: 1 })));
const column = (name: string) => {
  const index = orderRows.columns.findIndex((item) => item.name === name);
  return orderRows.rows.map((row) => Number(row[index]));
};
const range = (from: number, to: number, step = 1) =>
  Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const bins = (values: number[], settings?: Parameters<typeof makeBars>[1]): Bins => {
  const bars = makeBars(counted(values), settings);
  if (bars.type !== 'bins') {
    throw new Error(`These are ${bars.type}`);
  }
  return bars;
};
const sum = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);

describe('counting', () => {
  test('adds up equal values, sorts them, and leaves out those nobody has', () => {
    expect(
      countValues([
        { value: 3, count: 2 },
        { value: -1, count: 1 },
        { value: 3, count: 5 },
        { value: 8, count: 0 },
        { value: -0, count: 1 },
        { value: 0, count: 1 },
      ]),
    ).toEqual([
      { value: -1, count: 1 },
      { value: 0, count: 2 },
      { value: 3, count: 7 },
    ]);
  });
});

describe('percentiles', () => {
  // Each was worked out with Postgres's percentile_cont.
  test.each([
    [[1, 2, 3, 4], 50, 2.5],
    [[1, 2, 3, 4], 25, 1.75],
    [[15, 20, 35, 40, 50], 40, 29],
    [[7], 90, 7],
    [[1, 1, 1, 10], 75, 3.25],
    [[-5, 0, 5], 50, 0],
  ])('of %j at %d%% is %d', (values, percent, expected) => {
    expect(percentile(counted(values), percent)).toBeCloseTo(expected, 10);
  });

  test('are the same from rows and from counts', () => {
    const items = column('items');
    const totals = new Map<number, number>();
    items.forEach((item) => totals.set(item, (totals.get(item) ?? 0) + 1));
    const sorted = [...items].sort((a, b) => a - b);
    const fromCounts = countValues([...totals].map(([value, count]) => ({ value, count })));
    for (const percent of [0.1, 10, 25, 50, 75, 90, 99.9]) {
      const place = (percent / 100) * (sorted.length - 1);
      const [low, high] = [sorted[Math.floor(place)]!, sorted[Math.ceil(place)]!];
      expect(percentile(fromCounts, percent)).toBeCloseTo(low + (high - low) * (place % 1), 10);
    }
    expect(average(fromCounts)).toBeCloseTo(sum(items) / items.length, 10);
  });
});

describe('bins', () => {
  test('every value is in exactly one bar, whatever the settings', () => {
    for (const name of ['total', 'items', 'profit']) {
      for (const settings of [
        undefined,
        { by: 'width', width: 7 } as const,
        { by: 'count', count: 12 } as const,
        { from: 10, to: 40 },
        { from: 1000 },
        { to: -1000 },
      ]) {
        const { counts, under, over } = bins(column(name), settings);
        expect(sum(counts) + under + over).toBe(2000);
      }
    }
  });

  test('money gets round bins, with a long tail in a bar of its own', () => {
    const made = bins(column('total'));
    expect(made).toMatchObject({ start: 0, width: 10, under: 0, whole: false });
    expect(made.counts).toHaveLength(24);
    expect(made.over).toBe(column('total').filter((total) => total >= 240).length);
    expect(made.over).toBeGreaterThan(0);
  });

  test('one extreme value does not squeeze the others', () => {
    const made = bins([...range(1, 199).map((i) => i / 10), 12_500]);
    expect(made.counts.length).toBeGreaterThanOrEqual(8);
    expect(made.over).toBe(1);
    const both = bins([-9000, ...range(1, 199).map((i) => i / 10), 12_500]);
    expect([both.under, both.over]).toEqual([1, 1]);
  });

  test('whole numbers that span up to 30 get a bar each, with empty places for gaps', () => {
    expect(bins([1, 1, 2, 5])).toMatchObject({ start: 1, width: 1, counts: [2, 1, 0, 0, 1], under: 0, over: 0, whole: true });
    expect(bins(range(1, 30)).counts).toHaveLength(30);
    expect(bins(range(1, 100)).width).toBeGreaterThan(1);
    // The few with 500 items don't cost the others their own bars.
    const few = bins([...range(1, 1000).map((i) => (i % 8) + 1), 500]);
    expect(few).toMatchObject({ start: 1, width: 1, over: 1 });
    expect(few.counts).toHaveLength(8);
  });

  test('a value on an edge goes in the bin above it', () => {
    const made = bins([0, 10, 19.99, 20, 30], { by: 'width', width: 10 });
    expect(made.counts).toEqual([1, 2, 1, 1]);
    // Decimals that a computer can't hold exactly are still on their edge.
    expect(bins([0, 0.1, 0.2, 0.3, 0.6, 0.7], { by: 'width', width: 0.1 }).counts).toEqual([1, 1, 1, 1, 0, 0, 1, 1]);
  });

  test('starts and ends where the settings say, with the rest in the end bars', () => {
    expect(bins([1, 5, 10, 15, 20, 25], { by: 'width', width: 5, from: 5, to: 20 })).toMatchObject({
      start: 5,
      counts: [1, 1, 1],
      under: 1,
      over: 2,
    });
  });

  test('makes about as many as asked, of a round width', () => {
    const made = bins(column('total'), { by: 'count', count: 10 });
    expect(made.width).toBe(20);
    expect(bins(range(1, 1000), { by: 'count', count: 10 }).width).toBe(100);
  });

  test('values that are all the same share one bar', () => {
    expect(bins([5, 5, 5])).toMatchObject({ counts: [3], start: 5 });
    expect(makeBars(counted([2.5, 2.5]))).toEqual({ type: 'singles', values: [{ value: 2.5, count: 2 }] });
  });

  test('refuses more bars than anyone can read', () => {
    expect(makeBars(counted(range(1, 10_000)), { by: 'width', width: 1 })).toEqual({ type: 'too-many', bars: 10_000 });
    expect(makeBars(counted(range(0.5, 300.5)), { by: 'value' })).toEqual({ type: 'too-many', bars: 301 });
  });

  test.each([
    ['tiny', range(1, 500).map((i) => i * 1e-7)],
    ['huge', range(1, 500).map((i) => i * 1e12)],
    ['negative', range(1, 500).map((i) => -i / 3)],
    ['two', [1.5, 9000.25]],
    ['mostly zero', [...range(1, 990).map(() => 0), ...range(1, 10).map((i) => i * 1000)]],
  ])('makes a readable number of bins of %s values', (_name, values) => {
    const { counts, under, over } = bins(values);
    expect(counts.length).toBeGreaterThanOrEqual(7);
    expect(counts.length).toBeLessThanOrEqual(40);
    expect(sum(counts) + under + over).toBe(values.length);
  });
});

test('counts the decimals of a number', () => {
  expect([1, 0.5, 20.25, 1e-7, 1.5e-7, 1e21].map(decimalsOf)).toEqual([0, 1, 2, 7, 8, 0]);
});

describe('labels of lines', () => {
  const overlap = (a: { left: number; row: number }, b: { left: number; row: number }, width: number) =>
    a.row === b.row && a.left < b.left + width && b.left < a.left + width;

  test('are centered on their lines when there is room', () => {
    expect(placeLabels([{ at: 100, width: 60 }, { at: 300, width: 60 }], 400, 2)).toEqual([
      { left: 70, row: 0 },
      { left: 270, row: 0 },
    ]);
    // At the edge, a label stays inside.
    expect(placeLabels([{ at: 5, width: 60 }], 400, 1)).toEqual([{ left: 0, row: 0 }]);
  });

  test('never overlap, or get crossed by the line of another', () => {
    for (const width of [120, 200, 300, 500, 900]) {
      const lines = [0.25, 0.15, 0.4, 0.6, 0.62].map((part) => ({ at: part * width, width: 80 }));
      const placed = placeLabels(lines, width, 2);
      placed.forEach((label, i) => {
        placed.forEach((other, j) => {
          if (label && other && i !== j) {
            expect(overlap(label, other, 80)).toBe(false);
            const crosses = other.row > label.row && lines[j]!.at > label.left && lines[j]!.at < label.left + 80;
            expect(crosses).toBe(false);
          }
        });
        if (label) {
          expect(label.left).toBeGreaterThanOrEqual(0);
          expect(label.left + 80).toBeLessThanOrEqual(width);
        }
      });
      // The first line is the most important, so it has a label wherever one fits.
      expect(placed[0]).not.toBeNull();
    }
  });

  test('move aside when that makes room for another', () => {
    // Order totals in a card of the gallery: the 25th percentile only fits against the edge.
    const placed = placeLabels(
      [{ at: 99, width: 96 }, { at: 61, width: 82 }, { at: 158, width: 82 }, { at: 246, width: 89 }],
      523,
      2,
    );
    expect(placed.every((label) => label !== null)).toBe(true);
  });

  test('are left out when nothing fits', () => {
    expect(placeLabels([{ at: 20, width: 80 }], 50, 2)).toEqual([null]);
  });
});
