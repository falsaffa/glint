import { Graph, layout } from '@dagrejs/dagre';

import type { SchemaTable } from '../query/schemaSlice';
import { fullName } from './schema';

/** A box's sizes, which schema.css draws it with. */
export const boxWidth = 300;
const headHeight = 52;
const rowHeight = 32;
const footHeight = 10;
/** Between a table and those it refers to, for their lines, and between tables above each other. */
const across = 160;
const down = 80;
/** Between groups of tables that nothing connects. */
const apart = 200;

export interface Place {
  x: number;
  y: number;
}

/**
 * How a line gets from one table to another without crossing any between them.
 * It goes up or down only in the lanes, which are between columns of tables,
 * and passes each column it doesn't stop at on a level that's free.
 */
export interface Route {
  lanes: number[];
  /** One fewer than the lanes. */
  levels: number[];
}

export interface Places {
  /** Where each table's top left corner goes, by its whole name. */
  at: Map<string, Place>;
  /** The way of each foreign key, by its lineId, from the table that has it. One from a table to itself has none. */
  routes: Map<string, Route>;
  /** Where the tables that connect to nothing start, or null when there are none, or nothing else. */
  loose: Place | null;
  /** How much room it all takes, from 0, 0. */
  width: number;
  height: number;
}

/** How tall a table's box is. It always has all its columns. */
export const boxHeight = (columns: number) => headHeight + columns * rowHeight + footHeight;

/** How far down its box a column's line starts. */
const rowMiddle = (table: SchemaTable, column: string) =>
  headHeight + (table.columns.findIndex(({ name }) => name === column) + 0.5) * rowHeight;

export const lineId = (table: SchemaTable, key: number) => `${fullName(table)}\u0000${key}`;

/** Two tables, of which the second refers to the first. */
type Pair = readonly [string, string];

const pairId = (a: string, b: string) => `${a}\u0000${b}`;

interface Group {
  names: string[];
  at: Map<string, Place>;
  /** The tables in each column, from the top. */
  columns: string[][];
  width: number;
  height: number;
}

/**
 * Where each table goes. Tables that connect are near each other, with what's
 * referred to on the left, and those that don't are together below. The same
 * tables always go in the same places, and never overlap.
 */
export function placeTables(tables: SchemaTable[]): Places {
  const height = new Map(tables.map((t) => [fullName(t), boxHeight(t.columns.length)]));
  const names = [...height.keys()].sort();
  const pairs = tables
    .flatMap((table) =>
      table.foreignKeys
        .map(({ target }): Pair => [fullName(target), fullName(table)])
        .filter(([to, from]) => to !== from && height.has(to)),
    )
    .sort((a, b) => (pairId(...a) < pairId(...b) ? -1 : 1));

  const groups = connected(names, pairs);
  const linked = groups.filter((group) => group.length > 1).map((group) => placeGroup(group, pairs, height));
  const alone = groups.filter((group) => group.length === 1).flat();

  const at = new Map<string, Place>();
  // The biggest first, side by side in rows, about as wide as a window is.
  linked.sort((a, b) => b.height - a.height || (a.names[0]! < b.names[0]! ? -1 : 1));
  const area = linked.reduce((sum, { width, height }) => sum + (width + apart) * (height + apart), 0);
  const wide = Math.max(...linked.map(({ width }) => width), Math.sqrt(area * 2.4), 4 * (boxWidth + down));
  let [x, y, rowEnd] = [0, 0, 0];
  const routes = new Map<string, Route>();
  for (const group of linked) {
    if (x > 0 && x + group.width > wide) {
      [x, y] = [0, rowEnd + apart];
    }
    for (const [name, place] of group.at) {
      at.set(name, { x: x + place.x, y: y + place.y });
    }
    routesIn(group, tables, height, { x, y }).forEach((route, id) => routes.set(id, route));
    x += group.width + apart;
    rowEnd = Math.max(rowEnd, y + group.height);
  }

  const start = linked.length > 0 ? rowEnd + apart : 0;
  // Without lines there's nothing to follow, so these fill columns: each in turn goes where there's most room.
  const room = alone.reduce((sum, name) => sum + (boxWidth + down) * (height.get(name)! + down), 0);
  const columns = Math.max(1, Math.round((linked.length > 0 ? wide : Math.sqrt(room * 2.4)) / (boxWidth + down)));
  const tops = Array.from({ length: columns }, () => start);
  for (const name of alone) {
    const column = tops.indexOf(Math.min(...tops));
    at.set(name, { x: column * (boxWidth + down), y: tops[column]! });
    tops[column]! += height.get(name)! + down;
  }
  const ends = [...at].map(([name, place]) => ({ x: place.x + boxWidth, y: place.y + height.get(name)! }));
  return {
    at,
    routes,
    loose: linked.length > 0 && alone.length > 0 ? { x: 0, y: start } : null,
    width: Math.max(0, ...ends.map((end) => end.x)),
    height: Math.max(0, ...ends.map((end) => end.y)),
  };
}

/**
 * The way of each foreign key in a group. Those to the same column share lanes
 * and levels, so they join before they get there.
 */
function routesIn({ columns, at }: Group, tables: SchemaTable[], height: Map<string, number>, corner: Place): Map<string, Route> {
  const columnOf = new Map(columns.flatMap((names, i) => names.map((name) => [name, i] as const)));
  // Where lines can pass each column: above its tables, between them, and below them.
  const free = columns.map((names) => {
    const last = names.at(-1)!;
    return [...names.map((name) => at.get(name)!.y - down / 2), at.get(last)!.y + height.get(last)! + down / 2];
  });

  const lines = tables.flatMap((table) =>
    table.foreignKeys.flatMap(({ columns: own, target, targetColumns }, i) => {
      const [from, to] = [columnOf.get(fullName(table)), columnOf.get(fullName(target))];
      if (from === undefined || to === undefined || from === to) {
        return [];
      }
      const step = Math.sign(to - from);
      const count = Math.abs(to - from);
      let y = at.get(fullName(table))!.y + rowMiddle(table, own[0]!);
      const goal = at.get(fullName(target))!.y + headHeight;
      const passes = Array.from({ length: count - 1 }, (_, n) => {
        const column = from + step * (n + 1);
        const detour = (level: number) => Math.abs(level - y) + Math.abs(level - goal);
        // Of those as short, the nearest to where the line is already.
        const slot = free[column]!.reduce(
          (best, level, i) => {
            const difference = detour(level) - detour(free[column]![best]!);
            return difference < 0 || (difference === 0 && Math.abs(level - y) < Math.abs(free[column]![best]! - y)) ? i : best;
          },
          0,
        );
        y = free[column]![slot]!;
        return `${column} ${slot}`;
      });
      const gaps = Array.from({ length: count }, (_, n) => String(Math.min(from + step * n, from + step * (n + 1))));
      return [{ id: lineId(table, i), passes, gaps, end: pairId(fullName(target), targetColumns[0]!) }];
    }),
  );

  /** Lines to different columns that go through the same room, side by side in it. */
  const sideBySide = (rooms: (line: (typeof lines)[number]) => string[], size: number) => {
    const ends = new Map<string, Set<string>>();
    lines.forEach((line) => rooms(line).forEach((room) => ends.set(room, (ends.get(room) ?? new Set()).add(line.end))));
    const sorted = new Map([...ends].map(([room, all]) => [room, [...all].sort()]));
    return (room: string, end: string) => {
      const all = sorted.get(room)!;
      return (all.indexOf(end) - (all.length - 1) / 2) * Math.min(16, size / all.length);
    };
  };
  const inGap = sideBySide((line) => line.gaps, across - 60);
  const inPass = sideBySide((line) => line.passes, down - 20);
  return new Map(
    lines.map(({ id, gaps, passes, end }) => [
      id,
      {
        lanes: gaps.map((gap) => corner.x + Number(gap) * (boxWidth + across) + boxWidth + across / 2 + inGap(gap, end)),
        levels: passes.map((pass) => {
          const [column, slot] = pass.split(' ').map(Number) as [number, number];
          return corner.y + free[column]![slot]! + inPass(pass, end);
        }),
      },
    ]),
  );
}

/** The names in groups that pairs connect, however far around. */
function connected(names: string[], pairs: Pair[]): string[][] {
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
function placeGroup(names: string[], pairs: Pair[], height: Map<string, number>): Group {
  const graph = new Graph();
  graph.setGraph({ rankdir: 'LR', ranksep: across, nodesep: down });
  graph.setDefaultEdgeLabel(() => ({}));
  const members = new Set(names);
  const inside = pairs.filter(([a]) => members.has(a));
  names.forEach((name) => graph.setNode(name, { width: boxWidth, height: height.get(name)! }));
  inside.forEach(([a, b]) => graph.setEdge(a, b));
  layout(graph);

  const ranks = new Map<number, { name: string; top: number }[]>();
  for (const name of names) {
    const { x, y } = graph.node(name) as { x: number; y: number };
    const rank = Math.round(x);
    ranks.set(rank, [...(ranks.get(rank) ?? []), { name, top: y - height.get(name)! / 2 }]);
  }

  // A table that many refer to, such as customers, would have them all in one long
  // column beside it. They take several instead, so the group isn't far taller than wide.
  const area = names.reduce((sum, name) => sum + (boxWidth + across) * (height.get(name)! + down), 0);
  const tallest = Math.max(1400, Math.sqrt(area) * 0.75);
  const referredTo = new Set(inside.map(([to]) => to));
  const total = (column: { name: string }[]) => column.reduce((sum, { name }) => sum + height.get(name)! + down, -down);
  const columns = [...ranks]
    .sort(([a], [b]) => a - b)
    .flatMap(([, rank]) => {
      rank.sort((a, b) => a.top - b.top);
      const all = total(rank);
      if (all <= tallest) {
        return [rank];
      }
      // Those that others refer to go last, beside the tables that do.
      rank.sort((a, b) => Number(referredTo.has(a.name)) - Number(referredTo.has(b.name)));
      const parts: (typeof rank)[] = [[]];
      for (const member of rank) {
        const part = parts.at(-1)!;
        if (part.length > 0 && total([...part, member]) > all / Math.ceil(all / tallest) + down) {
          parts.push([member]);
        } else {
          part.push(member);
        }
      }
      return parts;
    });
  if (columns.length > ranks.size) {
    // Dagre lined the rest up with one long column, which is gone, so everything is centered on one line.
    for (const column of columns) {
      let top = -total(column) / 2;
      for (const member of column) {
        member.top = top;
        top += height.get(member.name)! + down;
      }
    }
  }

  const top = Math.min(...columns.flat().map((member) => member.top));
  const at = new Map(
    columns.flatMap((column, i) => column.map((member) => [member.name, { x: i * (boxWidth + across), y: member.top - top }] as const)),
  );
  return {
    names,
    columns: columns.map((column) => column.map(({ name }) => name)),
    at,
    width: columns.length * (boxWidth + across) - across,
    height: Math.max(...names.map((name) => at.get(name)!.y + height.get(name)!)),
  };
}
