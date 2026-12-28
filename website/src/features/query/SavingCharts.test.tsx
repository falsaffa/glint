import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { createStore } from '../../store';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { renderRoutes } from '../../test-utils';
import { fetchCurrentUser } from '../session/sessionSlice';
import { QueryPage, SavedChartPage } from './QueryPage';
import { editorSnapshot } from './querySlice';
import { dailySales } from '../../charts/analyze/dailySales';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  runChart: vi.fn(),
  findFilters: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
  getChart: vi.fn(),
  createChart: vi.fn(),
  updateChart: vi.fn(),
  recordOpened: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  folderClient: api,
  chartClient: api,
  filterClient: api,
  searchClient: api,
}));
vi.mock('./SqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));
vi.mock('../../charts/analyze/engine', async (original) => ({
  ...(await original<typeof import('../../charts/analyze/engine')>()),
  loadEngine: async () => (await import('../../charts/analyze/testEngine')).testEngine,
}));

const connection = {
  id: 'c1',
  name: 'Shop',
  host: 'db',
  port: 5432,
  database: 'shop',
  username: 'reader',
  sslMode: 2,
  syncState: SyncState.SUCCEEDED,
  syncError: '',
  syncedAt: timestampFromMs(0),
};

const result = {
  outcome: {
    case: 'result',
    value: {
      columns: [
        { name: 'city', type: 'text' },
        { name: 'total', type: 'int8' },
      ],
      rows: [{ values: [{ text: 'Oslo' }, { text: '1' }] }, { values: [{ text: 'Rome' }, { text: '2' }] }],
      truncated: false,
      durationMs: 1n,
    },
  },
};

const config = { version: 1, type: 'pie', slices: { column: 'city' }, value: { column: 'total' } };
const stored = (changes = {}) => ({
  id: 'k1',
  folderId: 'f',
  name: 'Totals',
  description: 'By city',
  connectionId: 'c1',
  query: 'SELECT city, total FROM t',
  // As Postgres returns jsonb: its own spacing and key order.
  config: '{"type": "pie", "value": {"column": "total"}, "slices": {"column": "city"}, "version": 1}',
  version: 3n, access: FolderAccess.ADMIN,
  filters: [],
  ...changes,
});

beforeEach(() => {
  api.recordOpened.mockReset().mockResolvedValue({});
  api.listConnections
    .mockReset()
    .mockResolvedValue({ connections: [connection, { ...connection, id: 'c2', name: 'Warehouse' }] });
  api.getSchema.mockReset().mockResolvedValue({ tables: [] });
  api.runQuery.mockReset().mockResolvedValue(result);
  api.runChart.mockReset().mockResolvedValue(result);
  api.findFilters.mockReset().mockResolvedValue({ targets: [], unreadable: '' });
  api.listFolders.mockReset().mockResolvedValue({
    folders: [
      { id: 'm', name: 'My Folder', parentId: '', private: true, myFolder: true, access: FolderAccess.ADMIN },
      { id: 'f', name: 'Finance', parentId: '', private: false, myFolder: false, access: FolderAccess.ADMIN },
    ],
  });
  api.getChart.mockReset().mockResolvedValue({ chart: stored() });
  api.createChart.mockReset();
  api.updateChart.mockReset();
});

function renderPage(path: Parameters<typeof renderRoutes>[1]) {
  return renderRoutes(
    [
      { path: '/query/:connectionId?', element: <QueryPage /> },
      { path: '/charts/:chartId', element: <SavedChartPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    path,
  );
}

const saveButton = () => screen.findByRole('button', { name: 'Save' });

test('saves a new chart in My Folder, and then shows it as saved', async () => {
  api.createChart.mockImplementation(({ folderId, input }) =>
    Promise.resolve({ chart: { ...input, id: 'new', folderId, version: 1n, access: FolderAccess.ADMIN } }),
  );
  const { router } = renderPage('/query');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT city, total FROM t' } });
  // There's no chart to save until the query has run.
  expect((await saveButton()).hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await screen.findByText('Oslo');
  await waitFor(async () => expect((await saveButton()).hasAttribute('disabled')).toBe(false));
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Totals' } });

  fireEvent.click(await saveButton());
  const dialog = await screen.findByRole('dialog', { name: 'Save chart' });
  expect((within(dialog).getByLabelText(/Name/) as HTMLInputElement).value).toBe('Totals');
  expect(await within(dialog).findByRole('button', { name: 'Folder: My Folder' })).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText(/Description/), { target: { value: 'By city' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(router.state.location.pathname).toBe('/charts/new'));
  const { folderId, input } = api.createChart.mock.calls[0]![0];
  expect(folderId).toBe('m');
  expect(input).toMatchObject({
    name: 'Totals',
    description: 'By city',
    connectionId: 'c1',
    query: 'SELECT city, total FROM t',
  });
  // The suggested chart, as the format describes it.
  expect(JSON.parse(input.config)).toMatchObject({ version: 1, type: 'series', x: { column: 'city' } });
  expect(await screen.findByRole('button', { name: 'Saved' })).toBeTruthy();
  expect(await screen.findByText('Chart saved')).toBeTruthy();
  // The results stay. It's already open, so it isn't fetched or run again.
  expect(screen.getByText('Oslo')).toBeTruthy();
  expect(api.getChart).not.toHaveBeenCalled();
  expect(api.runQuery).toHaveBeenCalledTimes(1);
});

test('a chart started from a folder is saved there, even after switching databases', async () => {
  const { router } = renderPage({ pathname: '/query', state: { folderId: 'f' } });
  fireEvent.click(await screen.findByRole('combobox', { name: 'Database' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Warehouse' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/query/c2'));
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT city, total FROM t' } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await screen.findByText('Oslo');
  await waitFor(async () => expect((await saveButton()).hasAttribute('disabled')).toBe(false));
  fireEvent.click(await saveButton());
  const dialog = await screen.findByRole('dialog', { name: 'Save chart' });
  expect(await within(dialog).findByRole('button', { name: 'Folder: Organization › Finance' })).toBeTruthy();
});

test('saves a new chart whose results have nothing to draw, as a table', async () => {
  api.createChart.mockImplementation(({ folderId, input }) =>
    Promise.resolve({ chart: { ...input, id: 'new', folderId, version: 1n, access: FolderAccess.ADMIN } }),
  );
  // Text alone, which a bar or line chart can't draw.
  api.runQuery.mockResolvedValue({
    outcome: {
      case: 'result',
      value: {
        columns: [{ name: 'city', type: 'text' }],
        rows: [{ values: [{ text: 'Oslo' }] }],
        truncated: false,
        durationMs: 1n,
      },
    },
  });
  renderPage('/query');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT city FROM t' } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await screen.findByText('Oslo');
  await waitFor(async () => expect((await saveButton()).hasAttribute('disabled')).toBe(false));
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Cities' } });
  fireEvent.click(await saveButton());
  const dialog = await screen.findByRole('dialog', { name: 'Save chart' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.createChart).toHaveBeenCalled());
  expect(JSON.parse(api.createChart.mock.calls[0]![0].input.config)).toEqual({ version: 1, type: 'table' });
});

test('opens a saved chart and runs it as saved', async () => {
  renderPage('/charts/k1');
  expect(await screen.findByDisplayValue('Totals')).toBeTruthy();
  // A chart that exists opens on how it's drawn; a new one, on its database.
  expect(screen.getByRole('tab', { name: 'Visualization' }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByDisplayValue('By city')).toBeTruthy();
  expect((screen.getByLabelText('SQL') as HTMLTextAreaElement).value).toBe('SELECT city, total FROM t');
  // With no changes, the server runs the chart's own SQL.
  await waitFor(() => expect(api.runChart).toHaveBeenCalledWith({ chartId: 'k1', filters: [] }, expect.anything()));
  expect(api.runQuery).not.toHaveBeenCalled();
  // It opens on the chart, as saved, and spacing or key order isn't a change.
  expect(await screen.findByRole('img')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Saved' }).hasAttribute('disabled')).toBe(true);
});

test('a saved chart runs when it opens in development, too', async () => {
  // StrictMode cancels the first run as it unmounts, so the second mount runs it again.
  renderRoutes([{ path: '/charts/:chartId', element: <SavedChartPage /> }], '/charts/k1', undefined, { strict: true });
  expect(await screen.findByRole('img')).toBeTruthy();
  expect(screen.queryByText('Query cancelled.')).toBeNull();
});

test('saves changes over the saved chart, and discards them', async () => {
  api.updateChart.mockImplementation(({ id, input }) =>
    Promise.resolve({ chart: { ...stored(), ...input, id, version: 4n, access: FolderAccess.ADMIN } }),
  );
  renderPage('/charts/k1');
  const sql = await screen.findByLabelText('SQL');
  await screen.findByRole('button', { name: 'Saved' });

  fireEvent.change(sql, { target: { value: 'SELECT city, total FROM t2' } });
  fireEvent.click(await saveButton());
  await screen.findByRole('button', { name: 'Saved' });
  expect(await screen.findByText('Chart saved')).toBeTruthy();
  expect(api.updateChart).toHaveBeenCalledTimes(1);
  const { id, version, input } = api.updateChart.mock.calls[0]![0];
  expect([id, version, input.query, input.name]).toEqual(['k1', 3n, 'SELECT city, total FROM t2', 'Totals']);
  expect(JSON.parse(input.config)).toEqual(config);

  // The next save starts from the version just saved.
  fireEvent.click(screen.getByRole('tab', { name: 'Chart' }));
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'More ways to save' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Discard changes' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard changes' }));
  expect(await screen.findByDisplayValue('By city')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Saved' })).toBeTruthy();
});

test('offers Save as when someone else saved first', async () => {
  api.updateChart.mockRejectedValue(
    new ConnectError('Someone else saved this chart since you opened it.', Code.Aborted),
  );
  api.createChart.mockImplementation(({ folderId, input }) =>
    Promise.resolve({ chart: { ...stored(), ...input, id: 'copy', folderId, version: 1n, access: FolderAccess.ADMIN } }),
  );
  const { router } = renderPage('/charts/k1');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT 2' } });
  fireEvent.click(await saveButton());
  const conflict = await screen.findByRole('dialog', { name: 'Someone else saved this chart' });
  expect(screen.queryByText('Chart saved')).toBeNull();
  fireEvent.click(within(conflict).getByRole('button', { name: 'Save as…' }));

  const dialog = await screen.findByRole('dialog', { name: 'Save as a new chart' });
  expect((within(dialog).getByLabelText(/Name/) as HTMLInputElement).value).toBe('Totals (copy)');
  // It stays beside the original.
  expect(await within(dialog).findByRole('button', { name: 'Folder: Organization › Finance' })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/charts/copy'));
  expect(api.createChart.mock.calls[0]![0]).toMatchObject({
    folderId: 'f',
    input: { name: 'Totals (copy)', query: 'SELECT 2' },
  });
});

test('asks for a database when the chart’s connection was deleted', async () => {
  api.getChart.mockResolvedValue({ chart: stored({ connectionId: '' }) });
  renderPage('/charts/k1');
  expect(await screen.findByText(/database connection was deleted/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Run' }).hasAttribute('disabled')).toBe(true);
  expect(api.runQuery).not.toHaveBeenCalled();
  expect(api.runChart).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('combobox', { name: 'Database' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Warehouse' }));
  // Choosing one runs the query, and is a change to save.
  await waitFor(() =>
    expect(api.runQuery).toHaveBeenCalledWith({ connectionId: 'c2', query: stored().query }, expect.anything()),
  );
  expect(await saveButton()).toBeTruthy();
});

test('asks before leaving with changes', async () => {
  const { router } = renderPage('/charts/k1');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT 2' } });
  await act(() => router.navigate('/browse'));
  const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(router.state.location.pathname).toBe('/charts/k1');

  await act(() => router.navigate('/browse'));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Elsewhere')).toBeTruthy();
});

test('a new chart switches database without asking', async () => {
  const { router } = renderPage('/query/c1');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT 1' } });
  await act(() => router.navigate('/query/c2'));
  expect(router.state.location.pathname).toBe('/query/c2');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('refuses a chart from a newer release', async () => {
  api.getChart.mockResolvedValue({ chart: stored({ config: '{"version": 99}' }) });
  renderPage('/charts/k1');
  expect(await screen.findByText(/saved by a newer release of Glint/)).toBeTruthy();
});

test('runs again each time the chart opens, also when it’s still loaded', async () => {
  const { router } = renderPage('/charts/k1');
  await waitFor(() => expect(api.runChart).toHaveBeenCalledTimes(1));
  await screen.findByRole('button', { name: 'Saved' });
  await act(() => router.navigate('/browse'));
  await screen.findByText('Elsewhere');
  await act(() => router.navigate('/charts/k1'));
  await waitFor(() => expect(api.runChart).toHaveBeenCalledTimes(2));
  // It was still loaded, so it isn't fetched again.
  expect(api.getChart).toHaveBeenCalledTimes(1);
  // Search lists it under Recently opened, by its latest visit.
  expect(api.recordOpened.mock.calls).toEqual(Array(2).fill([{ kind: SearchKind.CHART, id: 'k1' }]));
});

function renderAs(role: 'viewer' | 'editor', path: string) {
  const store = createStore();
  store.dispatch(fetchCurrentUser.fulfilled({ id: 'u', email: 'u@example.com', name: 'U', role }, ''));
  return renderRoutes(
    [
      { path: '/query/:connectionId?', element: <QueryPage /> },
      { path: '/charts/:chartId', element: <SavedChartPage /> },
    ],
    path,
    store,
  );
}

test('a Viewer sees a chart and its filters, but no SQL, chart editor, or Save', async () => {
  api.getChart.mockResolvedValue({
    chart: stored({
      query: '',
      access: FolderAccess.VIEWER,
      filters: [{ id: 'f1', name: 'Status', kind: 2, targets: ['main/where/status'] }],
    }),
  });
  renderAs('viewer', '/charts/k1');
  expect(await screen.findByRole('heading', { name: 'Totals' })).toBeTruthy();
  expect(screen.getByText('You can view this chart and change its filters.')).toBeTruthy();
  await waitFor(() => expect(api.runChart).toHaveBeenCalledWith({ chartId: 'k1', filters: [] }, expect.anything()));
  expect(await screen.findByRole('img')).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Chart filters' })).toBeTruthy();
  expect(screen.queryByLabelText('SQL')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
  expect(screen.queryByRole('tab', { name: 'Visualization' })).toBeNull();
  // Nothing is asked of the database directly.
  expect(api.findFilters).not.toHaveBeenCalled();
  expect(api.runQuery).not.toHaveBeenCalled();
});

/** Sales of 98 days, the last 7 of them 40% lower. */
const daily = (() => {
  const { columns, rows } = dailySales({ days: 98, change: (i) => (i >= 91 ? 0.6 : 1) });
  const values = rows.map((row) => ({ values: row.map((text) => ({ text })) }));
  return { outcome: { case: 'result', value: { columns, rows: values, truncated: false, durationMs: 1n } } };
})();
const dailyConfig = { version: 1, type: 'series', x: { column: 'day' }, series: [{ type: 'bar', column: 'sales' }] };

test('a Viewer can analyze a chart, from the results already there', async () => {
  api.getChart.mockResolvedValue({
    chart: stored({ query: '', access: FolderAccess.VIEWER, config: JSON.stringify(dailyConfig) }),
  });
  api.runChart.mockResolvedValue(daily);
  renderAs('viewer', '/charts/k1');
  await screen.findByRole('img', { name: /bar chart of sales by day/ });
  const button = screen.getByRole('button', { name: 'Analyze' });
  fireEvent.click(button);
  expect(await screen.findByRole('heading', { name: 'Trend line' })).toBeTruthy();
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(api.runChart).toHaveBeenCalledTimes(1);
  fireEvent.click(button);
  expect(screen.queryByRole('heading', { name: 'Trend line' })).toBeNull();
});

test('analyzing runs no query, and is not a change to the chart', async () => {
  api.getChart.mockResolvedValue({ chart: stored({ config: JSON.stringify(dailyConfig) }) });
  api.runQuery.mockResolvedValue(daily);
  api.runChart.mockResolvedValue(daily);
  const { store } = renderAs('editor', '/charts/k1');
  await screen.findByRole('img', { name: /bar chart of sales by day/ });
  // The page looks for filters in the SQL a moment after it opens, whether or not anyone analyzes.
  await waitFor(() => expect(api.findFilters).toHaveBeenCalled());
  const before = editorSnapshot(store.getState().query);
  const calls = () => Object.values(api).reduce((sum, call) => sum + call.mock.calls.length, 0);
  const called = calls();
  fireEvent.click(screen.getByRole('tab', { name: 'Analyze' }));
  expect(await screen.findByRole('heading', { name: 'Trend line' })).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '99%' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Range' }));
  expect(await screen.findByRole('img', { name: /It shows the range\.$/ })).toBeTruthy();
  expect(calls()).toBe(called);
  expect(editorSnapshot(store.getState().query)).toBe(before);
});

test('an Editor with Viewer access sees the SQL, read-only, and no Save', async () => {
  api.getChart.mockResolvedValue({ chart: stored({ access: FolderAccess.VIEWER, folderAccess: FolderAccess.VIEWER }) });
  renderAs('editor', '/charts/k1');
  expect(await screen.findByRole('heading', { name: 'Totals' })).toBeTruthy();
  expect(screen.getByText(/you have Viewer access to its folder/)).toBeTruthy();
  expect(screen.getByLabelText('SQL').textContent).toBe('SELECT city, total FROM t');
  expect(screen.getByLabelText('SQL').tagName).not.toBe('TEXTAREA');
  expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
  await waitFor(() => expect(api.runChart).toHaveBeenCalled());
});

test('Viewers are told the Query page isn’t for them', async () => {
  renderAs('viewer', '/query');
  expect(await screen.findByText('Viewers don’t write queries')).toBeTruthy();
  expect(api.runQuery).not.toHaveBeenCalled();
});
