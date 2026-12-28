import { expect, test } from 'vitest';

import type { SchemaTable } from '../query/schemaSlice';
import { findTables, openedBy, referencesOf, referrers, shortName } from './schema';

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

test('finds tables by any part of their name, their schema, or a column', () => {
  const found = (wanted: string) => findTables(tables, wanted).map(({ table, columns }) => [shortName(table), ...columns]);
  expect(found('')).toEqual([['club.members'], ['people'], ['visits']]);
  expect(found('club.mem')).toEqual([['club.members']]);
  expect(found('person')).toEqual([['club.members', 'person_id'], ['visits', 'person_id']]);
  expect(found('nothing')).toEqual([]);
  // Only tables found by a column are opened.
  expect(openedBy(findTables(tables, 'people'))).toEqual([]);
  expect(openedBy(findTables(tables, 'floor'))).toEqual(['public/visits']);
});
