/*
 * Finds places for the labels of level lines, at the ends of the lines and never
 * over each other. The labels of vertical lines are placed by placeLabels in
 * ../distribution.ts.
 */

export interface EndLabel {
  /** The top of where it would best be, from the top of the plot. */
  top: number;
  width: number;
}

export interface PlacedEndLabel {
  side: 'left' | 'right';
  top: number;
}

/**
 * Places labels at the right end, or at the left if the right is taken there.
 * Where both are, labels move apart, as little as they can, and stay in the
 * order of their lines. The first ones matter most: those that don't fit get null.
 */
export function placeEndLabels(labels: EndLabel[], plot: { width: number; height: number }, row: number): (PlacedEndLabel | null)[] {
  const most = Math.floor(plot.height / row);
  const [widest = 0, next = 0] = labels.map(({ width }) => width).sort((a, b) => b - a);
  const sides = widest + next + 24 <= plot.width ? (['right', 'left'] as const) : (['right'] as const);
  const taken = { right: [] as number[], left: [] as number[] };
  const inside = (top: number) => Math.min(Math.max(top, 0), plot.height - row);

  labels.forEach(({ top }, i) => {
    const free = sides.find((side) => taken[side].every((other) => Math.abs(inside(labels[other]!.top) - inside(top)) >= row));
    const emptiest = sides.reduce((a, b) => (taken[b].length < taken[a].length ? b : a));
    const side = free ?? emptiest;
    if (taken[side].length < most) {
      taken[side].push(i);
    }
  });

  const out: (PlacedEndLabel | null)[] = labels.map(() => null);
  for (const side of sides) {
    const order = taken[side].sort((a, b) => labels[a]!.top - labels[b]!.top);
    spread(order.map((i) => labels[i]!.top), plot.height, row).forEach((top, i) => {
      out[order[i]!] = { side, top };
    });
  }
  return out;
}

/** Moves sorted places at least a row apart, with the least movement in all, and within the height. */
function spread(tops: number[], height: number, row: number): number[] {
  // Without the rows between them, they only have to stay in order. Those that aren't share their average.
  const groups: { sum: number; count: number }[] = [];
  tops.forEach((top, i) => {
    groups.push({ sum: top - i * row, count: 1 });
    while (groups.length > 1) {
      const [before, last] = groups.slice(-2) as [{ sum: number; count: number }, { sum: number; count: number }];
      if (before.sum / before.count <= last.sum / last.count) {
        break;
      }
      groups.splice(-2, 2, { sum: before.sum + last.sum, count: before.count + last.count });
    }
  });
  const room = height - tops.length * row;
  return groups
    .flatMap(({ sum, count }) => Array.from({ length: count }, () => Math.min(Math.max(sum / count, 0), room)))
    .map((top, i) => top + i * row);
}
