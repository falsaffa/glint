import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { BrowsePage } from './BrowsePage';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { fetchBookmarks } from '../bookmarks/bookmarksSlice';
import { BookmarkKind } from '../../gen/glint/v1/bookmark_pb';
import { fetchCurrentUser } from '../session/sessionSlice';

const api = vi.hoisted(() => ({
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
  createFolder: vi.fn(),
  renameFolder: vi.fn(),
  moveFolder: vi.fn(),
  deleteFolder: vi.fn(),
  previewMove: vi.fn(),
  getFolderGrants: vi.fn(),
  setFolderGrants: vi.fn(),
  getChartGrants: vi.fn(),
  setChartGrants: vi.fn(),
  searchPrincipals: vi.fn(),
  listCharts: vi.fn(),
  renameChart: vi.fn(),
  moveChart: vi.fn(),
  deleteChart: vi.fn(),
  createDashboard: vi.fn(),
  renameDashboard: vi.fn(),
  moveDashboard: vi.fn(),
  deleteDashboard: vi.fn(),
  createDocument: vi.fn(),
  renameDocument: vi.fn(),
  moveDocument: vi.fn(),
  deleteDocument: vi.fn(),
  listBookmarks: vi.fn(),
  addBookmark: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  folderClient: api,
  chartClient: api,
  dashboardClient: api,
  documentClient: api,
  bookmarkClient: api,
}));

const wire = (id: string, name: string, parentId = '', extra = {}) => ({
  id,
  name,
  parentId,
  private: false,
  myFolder: false,
  sharedMyFolder: false,
  access: FolderAccess.ADMIN,
  ...extra,
});
let folders: ReturnType<typeof wire>[];
let canCreateTopLevel: boolean;
const everyone = { who: { case: 'groupId', value: 'e' }, name: 'Everyone', email: '', role: 0, everyone: true };
const ben = { who: { case: 'userId', value: 'u2' }, name: 'Ben', email: 'ben@example.com', role: Role.VIEWER, everyone: false };
/** Who a move gains or loses, as the server says. */
const changes = (...list: [object, FolderAccess, FolderAccess][]) => ({
  changes: list.map(([principal, before, after]) => ({ principal, before, after })),
});
let charts: Record<string, object[]>;
let dashboards: Record<string, object[]>;
let documents: Record<string, object[]>;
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
  canCreateTopLevel = true;
  api.listFolders.mockReset().mockImplementation(() => Promise.resolve({ folders, canCreateTopLevel }));
  api.previewMove.mockReset().mockResolvedValue({ changes: [] });
  api.searchPrincipals.mockReset().mockResolvedValue({ principals: [] });
  api.listShared.mockReset().mockResolvedValue({ items: [] });
  charts = {};
  dashboards = {};
  documents = {};
  api.listCharts
    .mockReset()
    .mockImplementation(({ folderId }) =>
      Promise.resolve({ charts: charts[folderId] ?? [], dashboards: dashboards[folderId] ?? [], documents: documents[folderId] ?? [] }),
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
    api.renameDocument,
    api.moveDocument,
    api.deleteDocument,
    api.setFolderGrants,
  ]) {
    method.mockReset().mockResolvedValue({});
  }
});

/** Clicks Move here once the server has said who the move gains or loses. */
async function moveHere(dialog: HTMLElement) {
  const button = within(dialog).getByRole('button', { name: 'Move here' });
  await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
  fireEvent.click(button);
}

/** Chooses what to make in the folder being shown. */
async function chooseNew(what: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'New in this folder' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: what }));
}

function renderBrowse(path = '/browse') {
  return renderRoutes([{ path: '/browse/:folderId?', element: <BrowsePage /> }], path);
}

test('opens on My Folder, with the organization folders below it', async () => {
  renderBrowse();
  expect(await screen.findByRole('heading', { name: 'My Folder' })).toBeTruthy();
  expect(screen.getByText('Only you can see this folder, unless you share it.')).toBeTruthy();
  const tree = screen.getByRole('navigation', { name: 'Folders' });
  const names = within(tree)
    .getAllByRole('link')
    .map((item) => item.querySelector('.mantine-NavLink-label')?.textContent);
  expect(names).toEqual(['My Folder', 'Drafts', 'Shared with me', 'Finance']);
  expect(within(tree).getByRole('link', { name: 'Finance' }).getAttribute('href')).toBe('/browse/f');
  // My Folder can be shared, but not renamed, moved, or deleted.
  fireEvent.click(screen.getByRole('button', { name: 'Actions for My Folder' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Share…']);
});

test('outlines what’s loading, and shows a folder’s own folders before its charts', async () => {
  charts.f = [chart('c', 'Sales by month', 'f')];
  const answers: (() => void)[] = [];
  const held =
    (answer: (request: { folderId: string }) => Promise<object>) => async (request: { folderId: string }) => {
      await new Promise<void>((resolve) => answers.push(resolve));
      return answer(request);
    };
  api.listFolders.mockImplementation(held(() => Promise.resolve({ folders, canCreateTopLevel })));
  api.listCharts.mockImplementation(held(() => Promise.resolve({ charts: charts.f, dashboards: [], documents: [] })));
  renderBrowse('/browse/f');
  expect(screen.getByRole('status', { name: 'Loading folders' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Folders' })).toBeNull();
  expect(screen.queryByText("This folder isn't here")).toBeNull();

  answers.shift()!();
  expect(await screen.findByRole('heading', { name: 'Finance' })).toBeTruthy();
  expect(screen.queryByRole('status', { name: 'Loading folders' })).toBeNull();
  expect(screen.getByRole('status', { name: 'Loading charts' })).toBeTruthy();
  // The outline's rows are only for the eye: these are the headings and Revenue.
  const table = screen.getByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(2);
  expect(within(table).getByRole('link', { name: 'Revenue' })).toBeTruthy();

  answers.shift()!();
  expect(await within(table).findByRole('link', { name: 'Sales by month' })).toBeTruthy();
  expect(screen.queryByRole('status', { name: 'Loading charts' })).toBeNull();
});

test('a folder isn’t called empty until its charts have loaded', async () => {
  let answer = () => {};
  api.listCharts.mockImplementation(
    () => new Promise((resolve) => (answer = () => resolve({ charts: [], dashboards: [], documents: [] }))),
  );
  renderBrowse('/browse/r');
  expect(await screen.findByRole('status', { name: 'Loading charts' })).toBeTruthy();
  expect(screen.queryByText('This folder is empty.')).toBeNull();
  answer();
  expect(await screen.findByText('This folder is empty.')).toBeTruthy();
});

test('Shared with me loads beside the folders, and only once', async () => {
  renderBrowse('/browse/shared');
  expect(screen.getByRole('heading', { name: 'Shared with me' })).toBeTruthy();
  expect(screen.getByRole('status', { name: 'Loading what’s shared with you' })).toBeTruthy();
  expect(await screen.findByRole('navigation', { name: 'Folders' })).toBeTruthy();
  expect(await screen.findByText('Nothing has been shared with you yet.')).toBeTruthy();
  expect(api.listShared).toHaveBeenCalledTimes(1);
});

test('shows a nested folder with its path', async () => {
  renderBrowse('/browse/r');
  expect(await screen.findByRole('heading', { name: 'Revenue' })).toBeTruthy();
  expect(screen.getByText('You can change this folder, what’s in it, and who has access to it.')).toBeTruthy();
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

test('warns when a move changes who has access', async () => {
  api.previewMove.mockImplementation(({ toFolderId }) =>
    Promise.resolve(toFolderId === 'f' ? changes([everyone, FolderAccess.UNSPECIFIED, FolderAccess.EDITOR]) : { changes: [] }),
  );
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
  expect(await within(dialog).findByText('Everyone gains Editor access')).toBeTruthy();
  expect(within(dialog).getByText('Moving Drafts and everything in it changes who has access')).toBeTruthy();
  expect(api.previewMove).toHaveBeenLastCalledWith({
    folderId: 'd',
    chartId: '',
    dashboardId: '',
    documentId: '',
    fromFolderId: 'm',
    toFolderId: 'f',
  });
  await moveHere(dialog);
  await waitFor(() => expect(api.moveFolder).toHaveBeenCalledWith({ id: 'd', parentId: 'f' }));
});

test('moves a folder to the top of the organization folders', async () => {
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Revenue' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: /^Organization/ }));
  await moveHere(dialog);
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

test('a row opens what it lists when clicked anywhere, but its menu stays its own', async () => {
  charts.f = [chart('k1', 'Shares', 'f', { type: 'pie' })];
  const { router } = renderBrowse('/browse/f');
  const row = (await screen.findByRole('link', { name: 'Shares' })).closest('tr')!;

  // The menu's button and items do their own thing.
  fireEvent.click(within(row).getByRole('button', { name: 'Actions for Shares' }));
  expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy();
  expect(router.state.location.pathname).toBe('/browse/f');

  // Anywhere else on the row opens the chart, as its name does.
  fireEvent.click(within(row).getByText('Pie chart'));
  await waitFor(() => expect(router.state.location.pathname).toBe('/charts/k1'));
});

test('renames, moves, and deletes a chart', async () => {
  charts.f = [chart('k1', 'Shares', 'f')];
  api.previewMove.mockResolvedValue(changes([everyone, FolderAccess.EDITOR, FolderAccess.UNSPECIFIED]));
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
  expect(await within(dialog).findByText('Everyone loses access')).toBeTruthy();
  // The chart's own grants go with it, so the preview counts them.
  expect(api.previewMove).toHaveBeenLastCalledWith({
    folderId: '',
    chartId: 'k1',
    dashboardId: '',
    documentId: '',
    fromFolderId: 'f',
    toFolderId: 'm',
  });
  await moveHere(dialog);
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

test.each([
  ['admin' as const, true],
  ['editor' as const, false],
])('with role %s, a chart can become a metric: %s', async (role, offered) => {
  charts.f = [chart('k1', 'Shares', 'f')];
  const store = createStore();
  store.dispatch(fetchCurrentUser.fulfilled({ id: 'u', email: 'c@example.com', name: 'Cy', role }, ''));
  const { router } = renderRoutes([{ path: '/browse/:folderId?', element: <BrowsePage /> }, { path: '/context/new', element: null }], '/browse/f', store);
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Shares' }));
  await screen.findByRole('menuitem', { name: 'Rename' });
  const make = screen.queryByRole('menuitem', { name: 'Make this a metric' });
  expect(make !== null).toBe(offered);
  if (make) {
    fireEvent.click(make);
    await waitFor(() => expect(router.state.location).toMatchObject({ pathname: '/context/new', search: '?chart=k1' }));
  }
});

test('drags a chart onto a folder in the list', async () => {
  charts.f = [chart('k1', 'Shares', 'f')];
  renderBrowse('/browse/f');
  await within(await screen.findByRole('table')).findByRole('link', { name: 'Shares' });
  drag(row('Shares'), row('Revenue'));
  // Nobody gains or loses access, so it moves without asking.
  await waitFor(() => expect(api.moveChart).toHaveBeenCalledWith({ id: 'k1', folderId: 'r' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('asks before a drag changes who has access', async () => {
  api.previewMove.mockResolvedValue(
    changes([everyone, FolderAccess.EDITOR, FolderAccess.UNSPECIFIED], [ben, FolderAccess.VIEWER, FolderAccess.EDITOR]),
  );
  renderBrowse('/browse/f');
  await screen.findByRole('table');
  drag(row('Revenue'), inTree('My Folder'));
  const dialog = await screen.findByRole('dialog', { name: 'Move Revenue to My Folder?' });
  expect(within(dialog).getByText('Everyone loses access')).toBeTruthy();
  expect(within(dialog).getByText('Ben goes from Viewer to Editor')).toBeTruthy();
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
  await chooseNew('Dashboard');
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

test.each([
  [0, 0, 'Deleting a dashboard can’t be undone.'],
  [0, 2, 'Deleting a dashboard deletes its text too, and can’t be undone.'],
  [1, 1, 'Deleting a dashboard deletes its chart and its text too, and can’t be undone. Saved charts copied into it aren’t changed.'],
])('deleting a dashboard with %i charts and %i texts says what goes with it', async (chartCount, textCount, message) => {
  dashboards.f = [{ ...dashboard('b1', 'Overview', 'f', chartCount), textCount }];
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Overview' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  expect(within(await screen.findByRole('dialog')).getByText(message)).toBeTruthy();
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
  await moveHere(dialog);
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

test('lists My Folder, then folders shared from others’ My Folders, then the organization’s', async () => {
  folders = [
    ...folders,
    wire('z', 'Zoe’s Folder', '', { sharedMyFolder: true, access: FolderAccess.EDITOR }),
    wire('a', 'Ada’s Folder', '', { sharedMyFolder: true, access: FolderAccess.VIEWER }),
  ];
  renderBrowse('/browse/z');
  expect(await screen.findByRole('heading', { name: 'Zoe’s Folder' })).toBeTruthy();
  const tree = screen.getByRole('navigation', { name: 'Folders' });
  expect(
    within(tree)
      .getAllByRole('link')
      .map((item) => item.querySelector('.mantine-NavLink-label')?.textContent),
  ).toEqual(['My Folder', 'Shared with me', 'Ada’s Folder', 'Zoe’s Folder', 'Finance']);
  // An Editor there can add to it, but not move, rename, or share it.
  expect(screen.getByRole('button', { name: 'New folder' }).hasAttribute('data-disabled')).toBe(false);
  expect(screen.queryByRole('button', { name: 'Actions for Zoe’s Folder' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Share…' })).toBeNull();
});

test('starts a chart from the folder being shown, which the chart remembers', async () => {
  const { router } = renderRoutes(
    [
      { path: '/browse/:folderId?', element: <BrowsePage /> },
      { path: '/query', element: <p>Query page</p> },
    ],
    '/browse/r',
  );
  await chooseNew('Chart');
  await waitFor(() => expect(router.state.location.pathname).toBe('/query'));
  expect(router.state.location.state).toEqual({ folderId: 'r' });
});

test('a folder shown on the way to another shows nothing else', async () => {
  folders = [
    wire('f', 'Finance', '', { access: FolderAccess.UNSPECIFIED }),
    wire('p', 'Payroll', 'f', { access: FolderAccess.VIEWER }),
  ];
  charts.f = [chart('k1', 'Secret', 'f')];
  renderBrowse('/browse/f');
  expect(await screen.findByText(/only on the way to folders inside it/)).toBeTruthy();
  expect(within(screen.getByRole('table')).getByRole('link', { name: 'Payroll' })).toBeTruthy();
  expect(screen.queryByText('Secret')).toBeNull();
  expect(api.listCharts).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
});

test('with Viewer access, nothing can be changed, and New says why', async () => {
  folders = [wire('f', 'Finance', '', { access: FolderAccess.VIEWER }), wire('r', 'Revenue', 'f', { access: FolderAccess.VIEWER })];
  charts.f = [chart('k1', 'Shares', 'f')];
  renderBrowse('/browse/f');
  await within(await screen.findByRole('table')).findByRole('link', { name: 'Shares' });
  expect(screen.getByText('You can view what’s in this folder.')).toBeTruthy();
  for (const name of ['New folder', 'New in this folder']) {
    const button = screen.getByRole('button', { name });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.mouseEnter(button);
    expect((await screen.findByRole('tooltip')).textContent).toBe(
      'You don’t have access to create anything in this folder.',
    );
    fireEvent.mouseLeave(button);
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  }
  expect(screen.queryByRole('button', { name: 'Actions for Revenue' })).toBeNull();
  // A chart can still be shared, up to the Viewer access they have.
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Shares' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Share…']);
  expect(row('Shares').getAttribute('draggable')).toBeNull();
  expect(row('Revenue').getAttribute('draggable')).toBeNull();
});

test('an Editor can delete a folder inside, but not rename, move, or share it', async () => {
  folders = [wire('f', 'Finance', '', { access: FolderAccess.EDITOR }), wire('r', 'Revenue', 'f', { access: FolderAccess.EDITOR })];
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Revenue' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Delete']);
  // Finance is at the top, and deleting it there needs Admin.
  expect(screen.queryByRole('button', { name: 'Actions for Finance' })).toBeNull();
});

test('no + by Organization when the top-level setting doesn’t allow it', async () => {
  canCreateTopLevel = false;
  renderBrowse('/browse/f');
  await screen.findByRole('heading', { name: 'Finance' });
  expect(screen.queryByRole('button', { name: 'New organization folder' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Revenue' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByRole('button', { name: /^Organization/ })).toBeNull();
});

test('a Viewer with no My Folder opens on the first folder shared with them, with no New', async () => {
  folders = [wire('f', 'Finance', '', { access: FolderAccess.VIEWER })];
  const store = createStore();
  store.dispatch(fetchCurrentUser.fulfilled({ id: 'u', email: 'c@example.com', name: 'Cy', role: 'viewer' }, ''));
  renderRoutes([{ path: '/browse/:folderId?', element: <BrowsePage /> }], '/browse', store);
  expect(await screen.findByRole('heading', { name: 'Finance' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'New in this folder' })).toBeNull();
});

test('shares a folder', async () => {
  api.getFolderGrants.mockResolvedValue({
    grants: [{ principal: ben, level: FolderAccess.EDITOR }],
    inherited: [{ principal: everyone, level: FolderAccess.VIEWER, folderId: 'x', folderName: 'Top' }],
    myFolder: false,
  });
  const sales = { who: { case: 'groupId', value: 'g1' }, name: 'Sales', email: '', role: 0, everyone: false };
  api.searchPrincipals.mockImplementation(({ query }) => Promise.resolve({ principals: query === 'sa' ? [sales] : [] }));
  renderBrowse('/browse/f');
  fireEvent.click(await screen.findByRole('button', { name: 'Share…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Share Finance' });
  await within(dialog).findByText('Ben');
  // Ben is a Viewer, so the Editor grant can only let him view.
  expect(within(dialog).getByText('Viewer role: can only view')).toBeTruthy();
  expect(within(dialog).getByText('From Top')).toBeTruthy();

  const search = within(dialog).getByRole('combobox', { name: 'Add people or groups' });
  // Mantine takes a change to an input without focus for autofill, not typing.
  search.focus();
  fireEvent.change(search, { target: { value: 'sa' } });
  // The search offers groups apart from users, each saying which it is.
  expect(await screen.findByText('Groups')).toBeTruthy();
  fireEvent.click(await screen.findByRole('option', { name: /^Sales/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

  // Groups come first, then a divider, then users, each with its avatar and kind.
  const table = within(dialog).getByRole('table', { name: 'Access to this folder' });
  const rows = within(table).getAllByRole('row', { hidden: true });
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining('SalesGroup'),
    '',
    expect.stringContaining('BenUser · ben@example.com'),
  ]);
  expect(rows[1]!.querySelector('.mantine-Divider-root')).toBeTruthy();
  expect(rows[0]!.querySelector('svg')).toBeTruthy();
  expect(within(rows[2]!).getByText('BE')).toBeTruthy();

  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove Ben' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setFolderGrants).toHaveBeenCalled());
  const { folderId, grants } = api.setFolderGrants.mock.calls[0]![0];
  expect(folderId).toBe('f');
  expect(grants.map((g: { principal: { who: object }; level: FolderAccess }) => [g.principal.who, g.level])).toEqual([
    [{ case: 'groupId', value: 'g1' }, FolderAccess.VIEWER],
  ]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a Viewer shares a chart as Viewer, and can’t change an Editor’s grant', async () => {
  folders = [wire('f', 'Finance', '', { access: FolderAccess.VIEWER })];
  charts.f = [chart('k1', 'Shares', 'f')];
  const cy = { who: { case: 'userId', value: 'u3' }, name: 'Cy', email: 'cy@example.com', role: Role.EDITOR, everyone: false };
  api.getChartGrants.mockResolvedValue({
    sharing: {
      grants: [{ principal: cy, level: FolderAccess.EDITOR }],
      fromFolder: [{ principal: everyone, level: FolderAccess.VIEWER }],
      canGrant: FolderAccess.VIEWER,
    },
  });
  api.searchPrincipals.mockImplementation(({ query }) => Promise.resolve({ principals: query === 'be' ? [ben] : [] }));
  api.setChartGrants.mockReset().mockResolvedValue({});
  renderBrowse('/browse/f');
  await within(await screen.findByRole('table')).findByRole('link', { name: 'Shares' });
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Shares' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Share…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Share Shares' });
  await within(dialog).findByText('Cy');
  expect(within(dialog).getByText('You can view this chart, so you can share it as Viewer.')).toBeTruthy();
  // Cy's Editor grant is above the user's own access, so it can't be changed or removed.
  expect(within(dialog).queryAllByLabelText('Access for Cy')).toEqual([]);
  expect(within(dialog).queryByRole('button', { name: 'Remove Cy' })).toBeNull();
  // Everyone can view it through the folder already, so adding Everyone would give nothing.
  expect(within(within(dialog).getByRole('table', { name: 'Access from its folder' })).getByText('Everyone')).toBeTruthy();

  const search = within(dialog).getByRole('combobox', { name: 'Add people or groups' });
  search.focus();
  fireEvent.change(search, { target: { value: 'be' } });
  fireEvent.click(await screen.findByRole('option', { name: /^Ben/ }));
  // Viewer is all they're offered.
  const level = within(dialog).getAllByLabelText('Access to add')[0] as HTMLInputElement;
  expect(level.value).toBe('Viewer');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setChartGrants).toHaveBeenCalled());
  const { chartId, grants } = api.setChartGrants.mock.calls[0]![0];
  expect(chartId).toBe('k1');
  expect(grants.map((g: { principal: { who: object }; level: FolderAccess }) => [g.principal.who, g.level])).toEqual([
    [{ case: 'userId', value: 'u3' }, FolderAccess.EDITOR],
    [ben.who, FolderAccess.VIEWER],
  ]);
  // Saying so at the top of the page.
  expect(await screen.findByText('Chart shared')).toBeTruthy();
});

test('saving a chart’s shares unchanged saves nothing and says nothing', async () => {
  folders = [wire('f', 'Finance', '', { access: FolderAccess.EDITOR })];
  charts.f = [chart('k1', 'Shares', 'f')];
  api.getChartGrants.mockResolvedValue({ sharing: { grants: [], fromFolder: [], canGrant: FolderAccess.EDITOR } });
  api.setChartGrants.mockReset().mockResolvedValue({});
  renderBrowse('/browse/f');
  await within(await screen.findByRole('table')).findByRole('link', { name: 'Shares' });
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Shares' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Share…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Share Shares' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.setChartGrants).not.toHaveBeenCalled();
  expect(screen.queryByText('Chart shared')).toBeNull();
});

test('Shared with me lists what’s shared, newest first, and opens each', async () => {
  api.listShared.mockResolvedValue({
    items: [
      { kind: 1, id: 'k9', name: 'Margins', chartType: 'pie', sharedBy: 'Ada', sharedAt: timestampFromMs(Date.UTC(2026, 11, 23)) },
      { kind: 3, id: 'x', name: 'Ada’s Folder', chartType: '', sharedBy: '', sharedAt: timestampFromMs(Date.UTC(2026, 11, 1)) },
    ],
  });
  const { router } = renderBrowse('/browse');
  const tree = await screen.findByRole('navigation', { name: 'Folders' });
  fireEvent.click(within(tree).getByRole('link', { name: 'Shared with me' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/browse/shared'));
  expect(await screen.findByRole('heading', { name: 'Shared with me' })).toBeTruthy();
  expect(within(tree).getByRole('link', { name: 'Shared with me' }).getAttribute('aria-current')).toBe('page');
  const table = await screen.findByRole('table', { name: 'Shared with me' });
  expect(within(table).getAllByRole('link').map((link) => link.textContent)).toEqual(['Margins', 'Ada’s Folder']);
  expect(within(row('Margins')).getByText('Pie chart')).toBeTruthy();
  expect(within(row('Margins')).getByText(/^By Ada, /)).toBeTruthy();
  fireEvent.click(within(table).getByRole('link', { name: 'Margins' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/charts/k9'));
});

test('Shared with me says when nothing is shared', async () => {
  renderBrowse('/browse/shared');
  expect(await screen.findByText('Nothing has been shared with you yet.')).toBeTruthy();
});

test('bookmarks from a row’s icon or menu, for Viewers too', async () => {
  folders = [
    wire('f', 'Finance', '', { access: FolderAccess.VIEWER }),
    wire('r', 'Revenue', 'f', { access: FolderAccess.VIEWER }),
  ];
  charts.f = [chart('k1', 'Shares', 'f')];
  const list: object[] = [];
  api.listBookmarks.mockReset().mockResolvedValue({ bookmarks: list });
  api.addBookmark.mockReset().mockImplementation(({ item }: { item: object }) => {
    list.push({ item, name: 'Some name', chartType: '', folderName: '' });
    return Promise.resolve({ bookmarks: [...list] });
  });
  const { store } = renderBrowse('/browse/f');
  await store.dispatch(fetchBookmarks());
  await within(await screen.findByRole('table')).findByRole('link', { name: 'Shares' });

  // The icon shows while pointing at the row, and stays once it's bookmarked.
  const icon = within(row('Shares')).getByRole('button', { name: 'Bookmark Shares' });
  expect(icon.style.opacity).toBe('0');
  fireEvent.mouseEnter(row('Shares'));
  expect(icon.style.opacity).toBe('1');
  fireEvent.click(icon);
  fireEvent.mouseLeave(row('Shares'));
  expect(icon.style.opacity).toBe('1');
  expect(api.addBookmark).toHaveBeenLastCalledWith({ item: { kind: BookmarkKind.CHART, id: 'k1' } });

  fireEvent.click(screen.getByRole('button', { name: 'Actions for Revenue' }));
  const menu = await screen.findByRole('menu');
  expect(within(menu).getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Bookmark']);
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Bookmark' }));
  await waitFor(() => expect(api.addBookmark).toHaveBeenLastCalledWith({ item: { kind: BookmarkKind.FOLDER, id: 'r' } }));

  // The folder that's open has one too.
  expect(screen.getByRole('button', { name: 'Bookmark Finance' }).getAttribute('aria-pressed')).toBe('false');
});

test('lists documents with the charts and dashboards, and renames, moves, drags, and deletes one', async () => {
  charts.f = [chart('k1', 'Shares', 'f')];
  documents.f = [
    {
      id: 'w1',
      name: 'Why refunds rose',
      folderId: 'f',
      description: 'On December 14',
      chartCount: 2,
      updatedBy: 'Ada',
      updatedAt: timestampFromMs(Date.UTC(2026, 11, 3)),
    },
  ];
  renderBrowse('/browse/f');
  const table = await screen.findByRole('table');
  const link = await within(table).findByRole('link', { name: 'Why refunds rose' });
  expect(link.getAttribute('href')).toBe('/documents/w1');
  expect(within(row('Why refunds rose')).getByText('Document')).toBeTruthy();
  expect(within(row('Why refunds rose')).getByText('On December 14')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Actions for Why refunds rose' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  fireEvent.change(screen.getByLabelText(/Name/), { target: { value: 'Refunds' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(api.renameDocument).toHaveBeenCalledWith({ id: 'w1', name: 'Refunds' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Why refunds rose' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Move…' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'My Folder' }));
  await moveHere(dialog);
  await waitFor(() => expect(api.moveDocument).toHaveBeenCalledWith({ id: 'w1', folderId: 'm' }));
  expect(api.previewMove).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: 'w1', chartId: '', dashboardId: '' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  drag(row('Why refunds rose'), row('Revenue'));
  await waitFor(() => expect(api.moveDocument).toHaveBeenCalledWith({ id: 'w1', folderId: 'r' }));

  fireEvent.click(await screen.findByRole('button', { name: 'Actions for Why refunds rose' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
  const confirm = await screen.findByRole('dialog');
  expect(within(confirm).getByText(/deletes its text and its 2 charts too/)).toBeTruthy();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledWith({ id: 'w1' }));
  expect(api.renameChart).not.toHaveBeenCalled();
  expect(api.deleteDashboard).not.toHaveBeenCalled();
});

test('creates a document in the folder being shown, and opens it', async () => {
  api.createDocument.mockResolvedValue({ document: { id: 'w9' } });
  const { router } = renderRoutes(
    [
      { path: '/browse/:folderId?', element: <BrowsePage /> },
      { path: '/documents/:id', element: <p>Document page</p> },
    ],
    '/browse/r',
  );
  await chooseNew('Document');
  const dialog = await screen.findByRole('dialog', { name: 'New document' });
  expect(within(dialog).getByRole('button', { name: 'Location: Organization › Finance › Revenue' })).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: 'Why refunds rose' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create document' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/documents/w9'));
  expect(api.createDocument).toHaveBeenCalledWith({ folderId: 'r', input: { name: 'Why refunds rose' } });
});
