export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Fills a box with one tile for each value, with areas in proportion and shapes
 * close to squares. Values must be above zero, the largest first. The tiles keep
 * that order, from the top left. This is the squarified treemap of Bruls,
 * Huizing, and van Wijk.
 */
export function squarify(values: number[], box: Box): Box[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  const areas = values.map((value) => (value / total) * box.width * box.height);
  const tiles: Box[] = [];
  let { x, y, width, height } = box;
  while (tiles.length < areas.length) {
    const start = tiles.length;
    // Each row runs along the shorter side, and takes tiles for as long as that makes them squarer.
    const length = Math.min(width, height);
    let end = start + 1;
    let sum = areas[start]!;
    while (end < areas.length && worst(areas, start, end + 1, sum + areas[end]!, length) <= worst(areas, start, end, sum, length)) {
      sum += areas[end]!;
      end++;
    }
    const upright = width >= height;
    const depth = length > 0 ? sum / length : 0;
    let along = upright ? y : x;
    for (const area of areas.slice(start, end)) {
      const size = depth > 0 ? area / depth : 0;
      tiles.push(upright ? { x, y: along, width: depth, height: size } : { x: along, y, width: size, height: depth });
      along += size;
    }
    if (upright) {
      x += depth;
      width = Math.max(0, width - depth);
    } else {
      y += depth;
      height = Math.max(0, height - depth);
    }
  }
  return tiles;
}

/** How far the least square tile of a row is from square: 1 is a square. */
function worst(areas: number[], start: number, end: number, sum: number, length: number): number {
  const depth = sum / length;
  // The largest comes first, and the smallest last.
  return Math.max(areas[start]! / depth ** 2, depth ** 2 / areas[end - 1]!);
}

/** Moves each edge in, but never by more than a quarter, so a thin tile stays visible. */
export function inset({ x, y, width, height }: Box, by: number): Box {
  const [dx, dy] = [Math.min(by, width / 4), Math.min(by, height / 4)];
  return { x: x + dx, y: y + dy, width: width - 2 * dx, height: height - 2 * dy };
}
