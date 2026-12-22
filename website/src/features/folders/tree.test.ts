import { expect, test } from 'vitest';

import type { Folder } from './foldersSlice';
import { childrenOf, pathTo, withDescendants } from './tree';

const folder = (id: string, name: string, parentId: string | null = null, myFolder = false): Folder => ({
  id,
  name,
  parentId,
  private: myFolder,
  myFolder,
  sharedMyFolder: false,
  access: 'admin',
});
const folders = [
  { ...folder('b', 'ben’s Folder'), sharedMyFolder: true },
  folder('f', 'finance'),
  folder('m', 'My Folder', null, true),
  folder('a', 'Analytics'),
  folder('r', 'Revenue', 'f'),
  folder('q', 'Q2', 'r'),
  folder('q10', 'Q10', 'r'),
];

test('lists My Folder first, then shared My Folders, then by name, ignoring case and counting numbers', () => {
  expect(childrenOf(folders, null).map((item) => item.id)).toEqual(['m', 'b', 'a', 'f']);
  expect(childrenOf(folders, 'r').map((item) => item.name)).toEqual(['Q2', 'Q10']);
});

test('finds the path down to a folder', () => {
  expect(pathTo(folders, 'q').map((item) => item.id)).toEqual(['f', 'r', 'q']);
  expect(pathTo(folders, 'gone')).toEqual([]);
  expect(pathTo(folders, null)).toEqual([]);
});

test('finds a folder and everything inside it', () => {
  expect([...withDescendants(folders, 'f')].sort()).toEqual(['f', 'q', 'q10', 'r']);
  expect([...withDescendants(folders, 'a')]).toEqual(['a']);
});
