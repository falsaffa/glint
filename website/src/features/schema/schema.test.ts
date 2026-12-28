import { expect, test } from 'vitest';

import { languages } from '../query/languages';
import type { SchemaTable } from '../query/schemaSlice';
import { findTables, fullName, leadingOut, listResults, mostDrawn, openedBy, referencesOf, referrers, shortName, toDraw } from './schema';

const table = (name: string, columns: string[], foreignKeys: SchemaTable['foreignKeys'] = [], schema = 'public'): SchemaTable => ({
  id: `${schema}/${name}`,
  schema,
  name,
  kind: 'table',
  comment: '',
  columns: columns.map((column) => ({ name: column, type: 'integer', nullable: false, primaryKey: column === 'id', comment: '' })),
  foreignKeys,
});
const key = (columns: string[], name: string, targetColumns = ['id']) => ({
  name: `${columns.join('_')}_fkey`,
  columns,
  target: { schema: 'public', name },
  targetColumns,
});

const people = table('people', ['id', 'manager_id'], [key(['manager_id'], 'people')]);
const members = table('members', ['id', 'person_id'], [key(['person_id'], 'people')], 'club');
const visits = table('visits', ['id', 'person_id', 'room', 'floor'], [
  key(['person_id'], 'people'),
  { ...key(['person_id'], 'members'), target: { schema: 'club', name: 'members' }, targetColumns: ['person_id'] },
  key(['floor', 'room'], 'rooms', ['floor', 'number']),
]);
const tables = [members, people, visits];

test('a column has every foreign key it’s in, not only the last', () => {
  expect(referencesOf(visits, 'person_id')).toEqual([
    { table: { schema: 'public', name: 'people' }, column: 'id' },
    { table: { schema: 'club', name: 'members' }, column: 'person_id' },
  ]);
  // Columns are paired in order, whatever order the table has them in.
  expect(referencesOf(visits, 'room')).toEqual([{ table: { schema: 'public', name: 'rooms' }, column: 'number' }]);
  expect(referencesOf(visits, 'id')).toEqual([]);
});

test('a table has what refers to it, itself included', () => {
  expect(referrers(tables).get('public.people')).toEqual([
    { table: { schema: 'club', name: 'members' }, column: 'person_id' },
    { table: { schema: 'public', name: 'people' }, column: 'manager_id' },
    { table: { schema: 'public', name: 'visits' }, column: 'person_id' },
  ]);
  expect(referrers(tables).get('public.visits')).toBeUndefined();
});

test('a table’s name has its schema only where that says something', () => {
  expect(shortName({ schema: 'public', name: 'people' }, languages.postgres)).toBe('people');
  expect(shortName({ schema: 'club', name: 'members' }, languages.postgres)).toBe('club.members');
  // A MongoDB connection has one database, so it's the same for all.
  expect(shortName({ schema: 'shop', name: 'orders' }, languages.mongodb)).toBe('orders');
});

test('finds tables by any part of their name, their schema, or a column', () => {
  const found = (wanted: string) => findTables(tables, wanted).map(({ table, columns }) => [shortName(table, languages.postgres), ...columns]);
  expect(found('')).toEqual([['club.members'], ['people'], ['visits']]);
  expect(found('club.mem')).toEqual([['club.members']]);
  expect(found('person')).toEqual([['club.members', 'person_id'], ['visits', 'person_id']]);
  expect(found('nothing')).toEqual([]);
  // Only tables found by a column are opened.
  expect(openedBy(findTables(tables, 'people'))).toEqual([]);
  expect(openedBy(findTables(tables, 'floor'))).toEqual(['public/visits']);
});

test('the search lists tables before columns, and the closest names first', () => {
  const some = [table('old_visits', ['visits']), table('visits', ['id']), table('visits_2025', ['visits_before', 'id'])];
  const listed = (most?: number) => {
    const { items, more } = listResults(some, 'visits', most);
    return { items: items.map(({ table, column }) => (column ? `${table.name}.${column}` : table.name)), more };
  };
  expect(listed()).toEqual({ items: ['visits', 'visits_2025', 'old_visits', 'old_visits.visits', 'visits_2025.visits_before'], more: 0 });
  expect(listed(2)).toEqual({ items: ['visits', 'visits_2025'], more: 3 });
});

test('with too many tables to draw, only one and those it connects to are', () => {
  const all = (count: number) => [people, ...Array.from({ length: count - 1 }, (_, i) => table(`t${i}`, ['id'], i < 2 ? [key(['id'], 'people')] : []))];
  expect(toDraw(all(mostDrawn), null)).toMatchObject({ around: null });
  expect(toDraw(all(mostDrawn + 1), null)).toBeNull();
  const around = toDraw(all(mostDrawn + 1), 'public.people')!;
  expect(around.tables.map(({ name }) => name)).toEqual(['people', 't0', 't1']);
  expect(around.around).toMatchObject({ left: 0 });

  // Even those can be too many, which it says.
  const star = [people, ...Array.from({ length: 200 }, (_, i) => table(`t${i}`, ['id'], [key(['id'], 'people')]))];
  const drawn = toDraw(star, 'public.people')!;
  expect(drawn.tables).toHaveLength(mostDrawn);
  expect(drawn.around!.left).toBe(201 - mostDrawn);
  expect(leadingOut(star, drawn.tables)).toBe(201 - mostDrawn);
  expect(leadingOut(star, star)).toBe(0);
  expect(new Set(drawn.tables.map(fullName)).size).toBe(mostDrawn);
});
