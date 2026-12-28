import { expect, test } from 'vitest';

import type { SchemaTable } from '../query/schemaSlice';
import { boxHeight, boxWidth, connectingColumns, placeTables } from './places';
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
  const { at } = placeTables(tables);
  const columns = connectingColumns(tables);
  const boxes = tables.map((table) => {
    const name = fullName(table);
    return { name, ...at.get(name)!, height: boxHeight(columns.get(name)!.length, table.columns.length) };
  });
  const overlapping = boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter((b) => a.x < b.x + boxWidth && b.x < a.x + boxWidth && a.y < b.y + b.height && b.y < a.y + a.height)
      .map((b) => `${a.name} and ${b.name}`),
  );
  expect(overlapping).toEqual([]);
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

test('a box has the columns that connect it, in the table’s order', () => {
  const [parent, child] = tablesOf({ parent: [], child: ['parent'] }) as [SchemaTable, SchemaTable];
  child.foreignKeys[0]!.targetColumns = ['title'];
  const columns = connectingColumns([parent, child]);
  expect(columns.get('public.parent')).toEqual(['id', 'title']);
  expect(columns.get('public.child')).toEqual(['id', 'parent_id']);
});
