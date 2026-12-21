import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { BrowsePage } from './BrowsePage';
import { renderRoutes } from '../../test-utils';

const api = vi.hoisted(() => ({
  listFolders: vi.fn(),
  createFolder: vi.fn(),
  renameFolder: vi.fn(),
  moveFolder: vi.fn(),
  deleteFolder: vi.fn(),
  listCharts: vi.fn(),
  renameChart: vi.fn(),
  moveChart: vi.fn(),
  deleteChart: vi.fn(),
  createDashboard: vi.fn(),
  renameDashboard: vi.fn(),
  moveDashboard: vi.fn(),
  deleteDashboard: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ folderClient: api, chartClient: api, dashboardClient: api }));

const wire = (id: string, name: string, parentId = '', extra = {}) => ({
  id,
  name,
  parentId,
  private: false,
  myFolder: false,
  ...extra,
});
let folders: ReturnType<typeof wire>[];
let charts: Record<string, object[]>;
let dashboards: Record<string, object[]>;
const chart = (id: string, name: string, folderId: string, extra = {}) => ({
  id,
  name,
  folderId,
  description: '',
  type: 'series',
  updatedBy: 'Ada',
  updatedAt: timestampFromMs(Date.UTC(2026, 11, 1)),
  ...extra,
});

beforeEach(() => {
  folders = [
    wire('m', 'My Folder', '', { private: true, myFolder: true }),
    wire('d', 'Drafts', 'm', { private: true }),
    wire('f', 'Finance'),
    wire('r', 'Revenue', 'f'),
  ];
  api.listFolders.mockReset().mockImplementation(() => Promise.resolve({ folders }));
  charts = {};
  dashboards = {};
  api.listCharts
    .mockReset()
    .mockImplementation(({ folderId }) =>
      Promise.resolve({ charts: charts[folderId] ?? [], dashboards: dashboards[folderId] ?? [] }),
    );
  for (const method of [
    api.createFolder,
    api.renameFolder,
    api.moveFolder,
    api.deleteFolder,
    api.renameChart,
    api.moveChart,
    api.deleteChart,
    api.createDashboard,
    api.renameDashboard,
    api.moveDashboard,
    api.deleteDashboard,
  ]) {
    method.mockReset().mockResolvedValue({});
  }
});

function renderBrowse(path = '/browse') {
  return renderRoutes([{ path: '/browse/:folderId?', element: <BrowsePage /> }], path);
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

test('lists the charts in a folder after its folders', async () => {
  charts.f = [
    chart('k2', 'Revenue by month', 'f', { description: 'For the board' }),
    chart('k1', 'Shares', 'f', { type: 'pie' }),
  ];
  renderBrowse('/browse/f');
  const table = await screen.findByRole('table');
  await within(table).findByRole('link', { name: 'Shares' });
  expect(
    within(table)
      .getAllByRole('link')
      .map((link) => link.textContent),
  ).toEqual(['Revenue', 'Revenue by month', 'Shares']);
  expect(within(table).getByRole('link', { name: 'Shares' }).getAttribute('href')).toBe('/charts/k1');
  expect(within(table).getByText('For the board')).toBeTruthy();
  expect(within(table).getByText('Pie chart')).toBeTruthy();
  expect(within(table).getAllByText(/^Ada, /)).toHaveLength(2);
});

test('renames, moves, and deletes a chart', async () => {
  charts.f = [chart('k1', 'Shares', 'f')];
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Shares' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Slices' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(api.renameChart).toHaveBeenCalledWith({ id: 'k1', name: 'Slices' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Shares' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  // A chart goes in a folder, not at the top.
  expect(within(dialog).queryByRole('button', { name: /^Organization/ })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: 'My Folder' }));
  expect(within(dialog).getByText(/Only you will be able to see Shares\./)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move here' }));
  await waitFor(() => expect(api.moveChart).toHaveBeenCalledWith({ id: 'k1', folderId: 'm' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Shares' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  charts.f = [];
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deleteChart).toHaveBeenCalledWith({ id: 'k1' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Shares' })).toBeNull());
});

const dataTransfer = () => ({ setData: () => undefined, effectAllowed: '', dropEffect: '' });
function drag(item: HTMLElement, onto: HTMLElement) {
  fireEvent.dragStart(item, { dataTransfer: dataTransfer() });
  fireEvent.dragOver(onto, { dataTransfer: dataTransfer() });
  fireEvent.drop(onto, { dataTransfer: dataTransfer() });
  fireEvent.dragEnd(item, { dataTransfer: dataTransfer() });
}
const row = (name: string) => within(screen.getByRole('table')).getByRole('link', { name }).closest('tr')!;
const inTree = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Folders' })).getByRole('link', { name });

test('drags a chart onto a folder in the list', async () => {
  charts.f = [chart('k1', 'Shares', 'f')];
  renderBrowse('/browse/f');
  await within(await screen.findByRole('table')).findByRole('link', { name: 'Shares' });
  drag(row('Shares'), row('Revenue'));
  // Both are shared, so it moves without asking.
  await waitFor(() => expect(api.moveChart).toHaveBeenCalledWith({ id: 'k1', folderId: 'r' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('asks before a drag makes a folder private', async () => {
  renderBrowse('/browse/f');
  await screen.findByRole('table');
  drag(row('Revenue'), inTree('My Folder'));
  const dialog = await screen.findByRole('dialog', { name: 'Move Revenue to My Folder?' });
  expect(within(dialog).getByText('Only you will be able to see Revenue and everything in it.')).toBeTruthy();
  expect(api.moveFolder).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
  await waitFor(() => expect(api.moveFolder).toHaveBeenCalledWith({ id: 'r', parentId: 'm' }));
});

test('drags a folder to the top of the organization folders', async () => {
  renderBrowse('/browse/f');
  await screen.findByRole('table');
  drag(row('Revenue'), screen.getByRole('group', { name: 'Organization' }));
  await waitFor(() => expect(api.moveFolder).toHaveBeenCalledWith({ id: 'r', parentId: '' }));
});

test('can’t drop a folder into itself or where it already is', async () => {
  renderBrowse('/browse/f');
  await screen.findByRole('table');
  const revenue = row('Revenue');
  fireEvent.dragStart(revenue, { dataTransfer: dataTransfer() });
  fireEvent.dragOver(inTree('Revenue'), { dataTransfer: dataTransfer() });
  expect(inTree('Revenue').hasAttribute('data-drop-target')).toBe(false);
  fireEvent.drop(inTree('Finance'), { dataTransfer: dataTransfer() });
  fireEvent.dragOver(inTree('My Folder'), { dataTransfer: dataTransfer() });
  expect(inTree('My Folder').getAttribute('data-drop-target')).toBe('true');
  fireEvent.dragEnd(revenue, { dataTransfer: dataTransfer() });
  expect(api.moveFolder).not.toHaveBeenCalled();
  // My Folder itself can't be dragged.
  expect(inTree('My Folder').getAttribute('draggable')).toBeNull();
});

test('sorts by a column when its heading is clicked, keeping folders first', async () => {
  charts.f = [
    chart('k1', 'Bravo', 'f', { type: 'pie', updatedAt: timestampFromMs(Date.UTC(2026, 0, 3)) }),
    chart('k2', 'alpha', 'f', { type: 'series', updatedAt: timestampFromMs(Date.UTC(2026, 0, 1)) }),
    chart('k3', 'Charlie', 'f', { type: 'series', updatedAt: timestampFromMs(Date.UTC(2026, 0, 2)) }),
  ];
  renderBrowse('/browse/f');
  const table = await screen.findByRole('table');
  await within(table).findByRole('link', { name: 'Bravo' });
  const order = () => within(table).getAllByRole('link').map((link) => link.textContent);
  const heading = (name: string) => within(table).getByRole('columnheader', { name });

  expect(order()).toEqual(['Revenue', 'alpha', 'Bravo', 'Charlie']);
  expect(heading('Name').getAttribute('aria-sort')).toBe('ascending');
  fireEvent.click(within(heading('Name')).getByRole('button'));
  expect(order()).toEqual(['Revenue', 'Charlie', 'Bravo', 'alpha']);
  expect(heading('Name').getAttribute('aria-sort')).toBe('descending');

  // Newest first.
  fireEvent.click(within(heading('Last saved')).getByRole('button'));
  expect(order()).toEqual(['Revenue', 'Bravo', 'Charlie', 'alpha']);
  expect(heading('Name').hasAttribute('aria-sort')).toBe(false);

  fireEvent.click(within(heading('Kind')).getByRole('button'));
  expect(order()).toEqual(['Revenue', 'alpha', 'Charlie', 'Bravo']);
});

const dashboard = (id: string, name: string, folderId: string, chartCount = 3) => ({
  id,
  name,
  folderId,
  description: 'Every week',
  chartCount,
  updatedBy: 'Ada',
  updatedAt: timestampFromMs(Date.UTC(2026, 11, 2)),
});

test('lists dashboards with the charts, sorted by name among them', async () => {
  charts.f = [chart('k1', 'Shares', 'f'), chart('k2', 'Accounts', 'f')];
  dashboards.f = [dashboard('b1', 'Overview', 'f')];
  renderBrowse('/browse/f');
  const table = await screen.findByRole('table');
  await within(table).findByRole('link', { name: 'Overview' });
  const names = within(table)
    .getAllByRole('link')
    .map((link) => link.textContent);
  expect(names).toEqual(['Revenue', 'Accounts', 'Overview', 'Shares']);
  expect(within(table).getByRole('link', { name: 'Overview' }).getAttribute('href')).toBe('/dashboards/b1');
  expect(within(row('Overview')).getByText('Dashboard')).toBeTruthy();
  expect(within(row('Overview')).getByText('Every week')).toBeTruthy();
});

test('creates a dashboard in the folder being shown, and opens it to edit', async () => {
  api.createDashboard.mockResolvedValue({ dashboard: { id: 'b9' } });
  const { router } = renderRoutes(
    [
      { path: '/browse/:folderId?', element: <BrowsePage /> },
      { path: '/dashboards/:id', element: <p>Dashboard page</p> },
    ],
    '/browse/r',
  );
  fireEvent.click(await screen.findByRole('button', { name: 'New dashboard' }));
  const dialog = await screen.findByRole('dialog', { name: 'New dashboard' });
  expect(within(dialog).getByRole('button', { name: 'Location: Organization › Finance › Revenue' })).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: 'Overview' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create dashboard' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b9'));
  expect(router.state.location.state).toEqual({ edit: true });
  expect(api.createDashboard).toHaveBeenCalledWith({
    folderId: 'r',
    input: { name: 'Overview', description: '', charts: [] },
  });
});

test('renames, moves, drags, and deletes a dashboard', async () => {
  dashboards.f = [dashboard('b1', 'Overview', 'f')];
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Overview' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Summary' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(api.renameDashboard).toHaveBeenCalledWith({ id: 'b1', name: 'Summary' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Overview' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'My Folder' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Move here' }));
  await waitFor(() => expect(api.moveDashboard).toHaveBeenCalledWith({ id: 'b1', folderId: 'm' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  drag(row('Overview'), row('Revenue'));
  await waitFor(() => expect(api.moveDashboard).toHaveBeenCalledWith({ id: 'b1', folderId: 'r' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Overview' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  const confirm = await screen.findByRole('dialog');
  expect(within(confirm).getByText(/deletes its 3 charts too/)).toBeTruthy();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deleteDashboard).toHaveBeenCalledWith({ id: 'b1' }));
  expect(api.renameChart).not.toHaveBeenCalled();
  expect(api.moveChart).not.toHaveBeenCalled();
  expect(api.deleteChart).not.toHaveBeenCalled();
});
