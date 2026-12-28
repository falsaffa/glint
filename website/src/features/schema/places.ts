import { Graph, layout } from '@dagrejs/dagre';

import type { SchemaTable } from '../query/schemaSlice';
import { fullName } from './schema';

/** A box's sizes, which schema.css draws it with. */
export const boxWidth = 240;
const headHeight = 40;
const rowHeight = 26;
/** Between a table and those it refers to, for their lines, and between tables above each other. */
const across = 90;
const down = 40;
/** Between groups of tables that nothing connects. */
const apart = 100;

export interface Place {
  x: number;
  y: number;
}

export interface Places {
  /** Where each table's top left corner goes, by its whole name. */
  at: Map<string, Place>;
  /** Where the tables that connect to nothing start, or null when there are none, or nothing else. */
  loose: Place | null;
  /** How much room it all takes, from 0, 0. */
  width: number;
  height: number;
}

/** The columns of each table that connect it: its primary key, and those in foreign keys from it or to it. */
export function connectingColumns(tables: SchemaTable[]): Map<string, string[]> {
  const used = new Map(tables.map((table) => [fullName(table), new Set<string>()]));
  for (const table of tables) {
    for (const { columns, target, targetColumns } of table.foreignKeys) {
      columns.forEach((column) => used.get(fullName(table))!.add(column));
      targetColumns.forEach((column) => used.get(fullName(target))?.add(column));
    }
  }
  return new Map(
    tables.map((table) => {
      const name = fullName(table);
      return [name, table.columns.filter((c) => c.primaryKey || used.get(name)!.has(c.name)).map((c) => c.name)];
    }),
  );
}

/** How tall a table's box is with some of its columns, and a line for the rest. */
export const boxHeight = (shown: number, all: number) => headHeight + (shown + (all > shown ? 1 : 0)) * rowHeight;

interface Group {
  names: string[];
  at: Map<string, Place>;
  width: number;
  height: number;
}

/**
 * Where each table goes. Tables that connect are near each other, with what's
 * referred to on the left, and those that don't are together below. The same
 * tables always go in the same places, and never overlap.
 */
export function placeTables(tables: SchemaTable[], columns = connectingColumns(tables)): Places {
  const height = new Map(tables.map((t) => [fullName(t), boxHeight(columns.get(fullName(t))!.length, t.columns.length)]));
  const names = [...height.keys()].sort();
  const pairs = tables.flatMap((table) =>
    table.foreignKeys
      .map(({ target }) => [fullName(target), fullName(table)] as const)
      .filter(([to, from]) => to !== from && height.has(to)),
  );

  const groups = connected(names, pairs);
  const linked = groups.filter((group) => group.length > 1).map((group) => placeGroup(group, pairs, height));
  const alone = groups.filter((group) => group.length === 1).flat();

  const at = new Map<string, Place>();
  // The biggest first, side by side in rows, about as wide as a window is.
  linked.sort((a, b) => b.height - a.height || (a.names[0]! < b.names[0]! ? -1 : 1));
  const area = linked.reduce((sum, { width, height }) => sum + (width + apart) * (height + apart), 0);
  const wide = Math.max(...linked.map(({ width }) => width), Math.sqrt(area * 2.4), 4 * (boxWidth + down));
  let [x, y, rowEnd] = [0, 0, 0];
  for (const group of linked) {
    if (x > 0 && x + group.width > wide) {
      [x, y] = [0, rowEnd + apart];
    }
    for (const [name, place] of group.at) {
      at.set(name, { x: x + place.x, y: y + place.y });
    }
    x += group.width + apart;
    rowEnd = Math.max(rowEnd, y + group.height);
  }

  const start = linked.length > 0 ? rowEnd + 1.5 * apart : 0;
  // Without lines there's nothing to follow, so these fill rows in the order of their names.
  const perRow = Math.max(1, Math.floor((linked.length > 0 ? wide : Math.sqrt(alone.length * 2.4) * boxWidth) / (boxWidth + down)));
  for (let first = 0, top = start; first < alone.length; first += perRow) {
    const row = alone.slice(first, first + perRow);
    row.forEach((name, i) => at.set(name, { x: i * (boxWidth + down), y: top }));
    top += Math.max(...row.map((name) => height.get(name)!)) + down;
  }
  const ends = [...at].map(([name, place]) => ({ x: place.x + boxWidth, y: place.y + height.get(name)! }));
  return {
    at,
    loose: linked.length > 0 && alone.length > 0 ? { x: 0, y: start } : null,
    width: Math.max(0, ...ends.map((end) => end.x)),
    height: Math.max(0, ...ends.map((end) => end.y)),
  };
}

/** The names in groups that pairs connect, however far around. */
function connected(names: string[], pairs: (readonly [string, string])[]): string[][] {
  const next = new Map(names.map((name) => [name, [] as string[]]));
  for (const [a, b] of pairs) {
    next.get(a)!.push(b);
    next.get(b)!.push(a);
  }
  const seen = new Set<string>();
  return names.flatMap((name) => {
    if (seen.has(name)) {
      return [];
    }
    seen.add(name);
    const group = [name];
    for (const member of group) {
      for (const other of next.get(member)!) {
        if (!seen.has(other)) {
          seen.add(other);
          group.push(other);
        }
      }
    }
    return [group.sort()];
  });
}

/** Lays out one group with dagre, which puts tables in columns so that few lines cross. */
function placeGroup(names: string[], pairs: (readonly [string, string])[], height: Map<string, number>): Group {
  const graph = new Graph();
  graph.setGraph({ rankdir: 'LR', ranksep: across, nodesep: down });
  graph.setDefaultEdgeLabel(() => ({}));
  const members = new Set(names);
  names.forEach((name) => graph.setNode(name, { width: boxWidth, height: height.get(name)! }));
  pairs.filter(([a]) => members.has(a)).forEach(([a, b]) => graph.setEdge(a, b));
  layout(graph);

  const ranks = new Map<number, { name: string; y: number }[]>();
  for (const name of names) {
    const { x, y } = graph.node(name) as { x: number; y: number };
    const rank = Math.round(x);
    ranks.set(rank, [...(ranks.get(rank) ?? []), { name, y }]);
  }
  const area = names.reduce((sum, name) => sum + (boxWidth + across) * (height.get(name)! + down), 0);
  // A table that many refer to, such as customers, would have them all in one long
  // column beside it. They take several instead, so the group isn't far taller than wide.
  const tallest = Math.max(700, Math.sqrt(area) * 0.75);

  const at = new Map<string, Place>();
  let x = 0;
  const rankOrder = [...ranks].sort(([a], [b]) => a - b).map(([, members]) => members.sort((a, b) => a.y - b.y));
  const blocks: { x: number; names: string[]; height: number; from: number | null }[] = [];
  for (const members of rankOrder) {
    const total = members.reduce((sum, { name }) => sum + height.get(name)! + down, -down);
    if (total <= tallest) {
      const first = members[0]!;
      // As dagre placed them, which lines up what connects.
      blocks.push({ x, names: members.map(({ name }) => name), height: total, from: first.y - height.get(first.name)! / 2 });
      members.forEach(({ name, y }) => at.set(name, { x, y: y - height.get(name)! / 2 }));
      x += boxWidth + across;
      continue;
    }
    const parts = Math.ceil(total / tallest);
    let part: string[] = [];
    let used = 0;
    const flush = () => {
      if (part.length > 0) {
        blocks.push({ x, names: part, height: used - down, from: null });
        // Closer than what they connect to, since they're one rank.
        x += boxWidth + across / 2;
      }
      [part, used] = [[], 0];
    };
    for (const { name } of members) {
      if (used > 0 && used + height.get(name)! > total / parts + down) {
        flush();
      }
      part.push(name);
      used += height.get(name)! + down;
    }
    flush();
    x += across / 2;
  }

  if (blocks.some(({ from }) => from === null)) {
    // Dagre lined the rest up with one long column, which is gone, so everything is centered on one line.
    const middle = Math.max(...blocks.map((block) => block.height)) / 2;
    for (const block of blocks) {
      let y = middle - block.height / 2;
      for (const name of block.names) {
        at.set(name, { x: block.x, y });
        y += height.get(name)! + down;
      }
    }
  }

  const top = Math.min(...names.map((name) => at.get(name)!.y));
  names.forEach((name) => (at.get(name)!.y -= top));
  return {
    names,
    at,
    width: Math.max(...names.map((name) => at.get(name)!.x)) + boxWidth,
    height: Math.max(...names.map((name) => at.get(name)!.y + height.get(name)!)),
  };
}
