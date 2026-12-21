import { Code, ConnectError } from '@connectrpc/connect';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, expect, test, vi } from 'vitest';

import { createStore } from '../../store';
import { BrowsePage } from './BrowsePage';

const api = vi.hoisted(() => ({
  listFolders: vi.fn(),
  createFolder: vi.fn(),
  renameFolder: vi.fn(),
  moveFolder: vi.fn(),
  deleteFolder: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ folderClient: api }));

const wire = (id: string, name: string, parentId = '', extra = {}) => ({
  id,
  name,
  parentId,
  private: false,
  myFolder: false,
  ...extra,
});
let folders: ReturnType<typeof wire>[];

beforeEach(() => {
  folders = [
    wire('m', 'My Folder', '', { private: true, myFolder: true }),
    wire('d', 'Drafts', 'm', { private: true }),
    wire('f', 'Finance'),
    wire('r', 'Revenue', 'f'),
  ];
  api.listFolders.mockReset().mockImplementation(() => Promise.resolve({ folders }));
  for (const method of [api.createFolder, api.renameFolder, api.moveFolder, api.deleteFolder]) {
    method.mockReset().mockResolvedValue({});
  }
});

function renderBrowse(path = '/browse') {
  render(
    <Provider store={createStore()}>
      <MantineProvider env="test">
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/browse/:folderId?" element={<BrowsePage />} />
          </Routes>
        </MemoryRouter>
      </MantineProvider>
    </Provider>,
  );
}

test('opens on My Folder, with the organization folders below it', async () => {
  renderBrowse();
  expect(await screen.findByRole('heading', { name: 'My Folder' })).toBeTruthy();
  expect(screen.getByText('Only you can see this folder.')).toBeTruthy();
  const tree = screen.getByRole('navigation', { name: 'Folders' });
  const names = within(tree)
    .getAllByRole('link')
    .map((item) => item.querySelector('.mantine-NavLink-label')?.textContent);
  expect(names).toEqual(['My Folder', 'Drafts', 'Finance']);
  expect(within(tree).getByRole('link', { name: 'Finance' }).getAttribute('href')).toBe('/browse/f');
  // My Folder can't be renamed, moved, or deleted.
  expect(screen.queryByRole('button', { name: 'Actions for My Folder' })).toBeNull();
});

test('shows a nested folder with its path', async () => {
  renderBrowse('/browse/r');
  expect(await screen.findByRole('heading', { name: 'Revenue' })).toBeTruthy();
  expect(screen.getByText('Everyone in your organization can see this folder.')).toBeTruthy();
  expect(screen.getByText('This folder is empty.')).toBeTruthy();
  const crumbs = screen.getAllByRole('link', { name: 'Finance' });
  expect(crumbs.length).toBeGreaterThan(0);
});

test('says so when a folder is gone', async () => {
  renderBrowse('/browse/gone');
  expect(await screen.findByText("This folder isn't here")).toBeTruthy();
});

test('creates a folder in the one being shown', async () => {
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'New folder' }));
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Budgets' } });
  expect(screen.getByRole('button', { name: 'Location: Organization › Finance' })).toBeTruthy();
  folders = [...folders, wire('b', 'Budgets', 'f')];
  api.createFolder.mockResolvedValue({ folder: folders.at(-1) });
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() => expect(api.createFolder).toHaveBeenCalledWith({ parentId: 'f', name: 'Budgets' }));
  // It opens the new folder.
  expect(await screen.findByRole('heading', { name: 'Budgets' })).toBeTruthy();
});

test('creates a folder somewhere else', async () => {
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'New folder' }));
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Scratch' } });
  fireEvent.click(screen.getByRole('button', { name: /^Location/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'My Folder' }));
  expect(screen.getByRole('button', { name: 'Location: My Folder' })).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Drafts' }));
  expect(screen.getByRole('button', { name: 'Location: My Folder › Drafts' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() => expect(api.createFolder).toHaveBeenCalledWith({ parentId: 'd', name: 'Scratch' }));
});

test('the + by Organization creates a folder at the top', async () => {
  renderBrowse('/browse/r');
  fireEvent.click(await screen.findByRole('button', { name: 'New organization folder' }));
  expect(screen.getByRole('button', { name: 'Location: Organization' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Sales' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  await waitFor(() => expect(api.createFolder).toHaveBeenCalledWith({ parentId: '', name: 'Sales' }));
});

test('keeps the dialog open with the reason when the server refuses', async () => {
  api.renameFolder.mockRejectedValue(
    new ConnectError("There's already a folder with this name here.", Code.AlreadyExists),
  );
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Revenue' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  const name = screen.getByLabelText(/Name/);
  expect((name as HTMLInputElement).value).toBe('Revenue');
  fireEvent.change(name, { target: { value: 'Costs' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  expect(await screen.findByText(/already a folder with this name/)).toBeTruthy();
  expect(api.renameFolder).toHaveBeenCalledWith({ id: 'r', name: 'Costs' });
});

test('warns when a move makes a private folder visible to everyone', async () => {
  renderBrowse('/browse/m');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Drafts' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  // A folder can't go inside itself.
  const drafts = within(dialog).getByRole('button', { name: 'Drafts' });
  expect(drafts.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(drafts);
  expect(within(dialog).getByRole('button', { name: 'Move here' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finance' }));
  expect(within(dialog).getByText(/Everyone in your organization will be able to see Drafts/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move here' }));
  await waitFor(() => expect(api.moveFolder).toHaveBeenCalledWith({ id: 'd', parentId: 'f' }));
});

test('moves a folder to the top of the organization folders', async () => {
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Revenue' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: /^Organization/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move here' }));
  await waitFor(() => expect(api.moveFolder).toHaveBeenCalledWith({ id: 'r', parentId: '' }));
});

test('deletes a folder', async () => {
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Revenue' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  folders = folders.filter((item) => item.id !== 'r');
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deleteFolder).toHaveBeenCalledWith({ id: 'r' }));
  expect(await screen.findByText('This folder is empty.')).toBeTruthy();
});
