import { expect, test } from 'vitest';

import type { SchemaTable } from '../query/schemaSlice';
import { boxHeight, boxWidth, lineId, placeTables } from './places';
import { fullName } from './schema';

/** Tables from what each refers to, such as { orders: ['customers'] }. */
function tablesOf(references: Record<string, string[]>): SchemaTable[] {
  return Object.entries(references).map(([name, targets]) => ({
    id: name,
    schema: 'public',
    name,
    kind: 'table',
    comment: '',
    columns: ['id', 'title', ...targets.map((target) => `${target}_id`)].map((column) => ({
      name: column,
      type: 'integer',
      nullable: false,
      primaryKey: column === 'id',
      comment: '',
    })),
    foreignKeys: targets.map((target) => ({
      name: `${name}_${target}`,
      columns: [`${target}_id`],
      target: { schema: 'public', name: target },
      targetColumns: ['id'],
    })),
  }));
}

function expectApart(tables: SchemaTable[]) {
  const { at, routes } = placeTables(tables);
  const boxes = tables.map((table) => {
    const name = fullName(table);
    return { name, ...at.get(name)!, height: boxHeight(table.columns.length) };
  });
  const overlapping = boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter((b) => a.x < b.x + boxWidth && b.x < a.x + boxWidth && a.y < b.y + b.height && b.y < a.y + a.height)
      .map((b) => `${a.name} and ${b.name}`),
  );
  expect(overlapping).toEqual([]);

  // Lines go up and down only between tables, and pass others where there's nothing.
  const crossing = tables.flatMap((table) =>
    table.foreignKeys.flatMap(({ target }, i) => {
      const [from, to] = [at.get(fullName(table))!, at.get(fullName(target))];
      if (!to || fullName(table) === fullName(target)) {
        return [];
      }
      const { lanes, levels } = routes.get(lineId(table, i))!;
      expect(levels).toHaveLength(lanes.length - 1);
      const [low, high] = [Math.min(from.x, to.x) + boxWidth, Math.max(from.x, to.x)];
      expect(lanes.every((x) => x > low && x < high)).toBe(true);
      return boxes
        .filter(
          (box) =>
            lanes.some((x, n) => {
              const [above, below] = [levels[n - 1] ?? from.y, levels[n] ?? to.y];
              return x > box.x && x < box.x + boxWidth && Math.max(above, below) > box.y && Math.min(above, below) < box.y + box.height;
            }) ||
            levels.some((y, n) => {
              const [left, right] = [Math.min(lanes[n]!, lanes[n + 1]!), Math.max(lanes[n]!, lanes[n + 1]!)];
              return left < box.x + boxWidth && box.x < right && y > box.y && y < box.y + box.height;
            }),
        )
        .map((box) => `${lineId(table, i)} over ${box.name}`);
    }),
  );
  expect(crossing).toEqual([]);
  expect(boxes.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
  return at;
}

const shop = tablesOf({
  customers: ['customers'],
  orders: ['customers', 'shops'],
  order_items: ['orders', 'products'],
  products: [],
  shops: [],
  // Around in a circle.
  a: ['b'],
  b: ['c'],
  c: ['a'],
  settings: [],
  logs: [],
});

test('nothing overlaps, and what’s referred to is on the left', () => {
  const at = expectApart(shop);
  const x = (name: string) => at.get(`public.${name}`)!.x;
  expect(x('customers')).toBeLessThan(x('orders'));
  expect(x('orders')).toBeLessThan(x('order_items'));
});

test('nothing overlaps when some tables are far longer than others', () => {
  const tables = tablesOf({ a: ['b'], b: ['c'], c: [], d: ['b'], e: [], f: [], g: [], h: [], i: [], j: [], k: [] });
  tables.forEach((table, i) => {
    const [first] = table.columns;
    table.columns.push(...Array.from({ length: (i % 3) * 40 }, (_, n) => ({ ...first!, name: `more_${n}`, primaryKey: false })));
  });
  expectApart(tables);
});

test('tables that connect to nothing are together, below the others', () => {
  const { at, loose } = placeTables(shop);
  const alone = ['public.logs', 'public.settings'];
  expect(alone.map((name) => at.get(name)!.y)).toEqual([loose!.y, loose!.y]);
  const others = [...at].filter(([name]) => !alone.includes(name));
  expect(Math.max(...others.map(([, { y }]) => y))).toBeLessThan(loose!.y);
  // With no others there's nothing to be apart from, and so no heading.
  expect(placeTables(tablesOf({ a: [], b: [] })).loose).toBeNull();
  // One that only refers to itself connects to no others.
  expect(placeTables(tablesOf({ a: ['a'], b: ['c'], c: [] })).loose).not.toBeNull();
});

test('the same tables go in the same places, whatever order they come in', () => {
  const places = (tables: SchemaTable[]) => Object.fromEntries([...placeTables(tables).at].sort(([a], [b]) => (a < b ? -1 : 1)));
  expect(places([...shop].reverse())).toEqual(places(shop));
});

test('a table that many refer to doesn’t make one long column', () => {
  const tables = tablesOf({
    customers: [],
    ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`about_${String(i).padStart(2, '0')}`, ['customers']])),
  });
  const places = [...expectApart(tables).values()];
  const spread = (key: 'x' | 'y') => Math.max(...places.map((p) => p[key])) - Math.min(...places.map((p) => p[key]));
  expect(spread('y')).toBeLessThan(2 * spread('x'));
});

test('a foreign key to a table that isn’t drawn is left out', () => {
  const some = shop.filter(({ name }) => ['orders', 'products'].includes(name));
  expect([...expectApart(some).keys()].sort()).toEqual(['public.orders', 'public.products']);
});
