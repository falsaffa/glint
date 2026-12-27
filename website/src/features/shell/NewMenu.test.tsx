import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';

import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { fetchFolders, type Access, type Folder } from '../folders/foldersSlice';
import { sqlChanged } from '../query/querySlice';
import { NewMenu } from './NewMenu';

test('New chart on an unsaved chart asks before starting another', async () => {
  const { store } = renderRoutes([{ path: '/query', element: <NewMenu /> }], '/query');
  act(() => {
    store.dispatch(sqlChanged('SELECT 1'));
  });
  const newChart = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Chart' }));
    return screen.findByRole('dialog', { name: 'Start a new chart?' });
  };

  fireEvent.click(within(await newChart()).getByRole('button', { name: 'Stay' }));
  expect(store.getState().query.sql).toBe('SELECT 1');

  fireEvent.click(within(await newChart()).getByRole('button', { name: 'Start a new chart' }));
  expect(store.getState().query.sql).toBe('');

  // With nothing to lose, it just starts afresh.
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chart' }));
  expect(screen.queryByRole('dialog', { name: 'Start a new chart?' })).toBeNull();
});

const folder = (id: string, access: Access, extra: Partial<Folder> = {}): Folder => ({
  id,
  name: id,
  parentId: null,
  private: false,
  myFolder: false,
  sharedMyFolder: false,
  access,
  ...extra,
});

/** The header's New at an address, once Browse has loaded the folders. */
function renderNew(path: string, folders: Folder[]) {
  const store = createStore();
  store.dispatch(fetchFolders.fulfilled({ items: folders, canCreateTopLevel: false }, ''));
  return renderRoutes([{ path: '*', element: <NewMenu /> }], path, store);
}

const mine = folder('mine', 'admin', { myFolder: true });

test.each([
  ['a folder', '/browse/finance', 'finance'],
  ['My Folder, where Browse opens', '/browse', 'mine'],
])('in Browse, New is for %s', async (_, path, folderId) => {
  const { router } = renderNew(path, [mine, folder('finance', 'editor')]);
  fireEvent.click(screen.getByRole('button', { name: 'New' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Chart' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/query'));
  expect(router.state.location.state).toEqual({ folderId });
});

test.each(['viewer', 'none'] as const)('New is off, and says why, in a folder with %s access', async (access) => {
  const { router } = renderNew('/browse/finance', [mine, folder('finance', access)]);
  const button = screen.getByRole('button', { name: 'New' });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(button);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.mouseEnter(button);
  expect(await screen.findByText('You don’t have access to create anything in this folder.')).toBeTruthy();

  // Shared with me isn't a folder, so what's made there goes in My Folder.
  for (const path of ['/browse/mine', '/browse/shared', '/']) {
    await act(() => router.navigate(path));
    expect(screen.getByRole('button', { name: 'New' }).getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  }
});
