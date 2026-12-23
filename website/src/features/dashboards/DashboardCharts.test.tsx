import { FilterKind } from '../../gen/glint/v1/filter_pb';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { DashboardChartPage } from './DashboardChartPage';
import { DashboardPage } from './DashboardPage';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';

const api = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  runDashboardChart: vi.fn(),
  updateDashboard: vi.fn(),
  updateDashboardChart: vi.fn(),
  createChart: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
  listCharts: vi.fn(),
  getChart: vi.fn(),
  runChart: vi.fn(),
  runQuery: vi.fn(),
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  findFilters: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  dashboardClient: api,
  folderClient: api,
  chartClient: api,
  queryClient: api,
  connectionClient: api,
  schemaClient: api,
  filterClient: api,
}));
vi.mock('../query/SqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

const config = '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}';
const connection = {
  id: 'c1',
  name: 'Shop',
  host: 'db',
  port: 5432,
  database: 'shop',
  username: 'reader',
  sslMode: 2,
  timeZone: 'UTC',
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
      rows: [{ values: [{ text: 'Oslo' }, { text: '1' }] }],
      truncated: false,
      durationMs: 1n,
    },
  },
};

beforeEach(() => {
  api.getDashboard.mockReset().mockResolvedValue({
    dashboard: {
      id: 'b1',
      folderId: 'f',
      name: 'Sales',
      description: '',
      version: 2n, texts: [], access: FolderAccess.ADMIN,
      filters: [],
      charts: [
        {
          id: 'a',
          title: 'Revenue',
          description: 'By city',
          connectionId: 'c1',
          sql: 'SELECT city, total FROM t',
          config,
          place: { column: 0, row: 0, width: 16, height: 12 },
          filters: [],
        },
      ],
    },
  });
  api.runDashboardChart.mockReset().mockResolvedValue(result);
  api.updateDashboard
    .mockReset()
    .mockImplementation(({ id, version, input }) =>
      Promise.resolve({ dashboard: { id, folderId: 'f', version: version + 1n, ...input } }),
    );
  api.listFolders.mockReset().mockResolvedValue({
    folders: [{ id: 'm', name: 'My Folder', parentId: '', private: true, myFolder: true, access: FolderAccess.ADMIN }],
  });
  api.listCharts.mockReset().mockResolvedValue({
    charts: [{ id: 'k1', folderId: 'm', name: 'Refunds', description: '', type: 'pie' }],
    dashboards: [{ id: 'b9', folderId: 'm', name: 'Not a chart', description: '', chartCount: 1 }],
  });
  api.getChart.mockReset().mockResolvedValue({
    chart: {
      id: 'k1',
      folderId: 'm',
      name: 'Refunds',
      description: 'Money back',
      connectionId: 'c1',
      sql: 'SELECT city, total FROM refunds',
      config,
      version: 1n, texts: [], access: FolderAccess.ADMIN,
      filters: [{ id: 'x', name: 'Created at', targets: ['main/where/created_at'] }],
    },
  });
  api.runChart.mockReset();
  api.runQuery.mockReset().mockResolvedValue(result);
  api.listConnections.mockReset().mockResolvedValue({ connections: [connection] });
  api.getSchema.mockReset().mockResolvedValue({ tables: [] });
  api.findFilters.mockReset().mockResolvedValue({ targets: [], unreadable: '' });
});

/** Opens Revenue from its title on the dashboard. */
async function openRevenue(access = FolderAccess.ADMIN) {
  const { dashboard } = await api.getDashboard();
  api.getDashboard.mockResolvedValue({ dashboard: { ...dashboard, access } });
  const rendered = renderDashboard();
  fireEvent.click(await screen.findByRole('link', { name: 'Revenue' }));
  await screen.findByDisplayValue('Revenue');
  return rendered;
}

function renderDashboard() {
  return renderRoutes(
    [
      { path: '/dashboards/:dashboardId', element: <DashboardPage /> },
      { path: '/dashboards/:dashboardId/charts/:chartId', element: <DashboardChartPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    '/dashboards/b1',
  );
}

async function startEditing() {
  const view = renderDashboard();
  await within(await screen.findByRole('region', { name: 'Revenue' })).findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await screen.findByRole('button', { name: 'Add' });
  return view;
}

const done = () => screen.getByRole('button', { name: 'Done' });
const sentCharts = () =>
  api.updateDashboard.mock.lastCall![0].input.charts as {
    id: string;
    title: string;
    sql: string;
    place: object;
    filters: object[];
  }[];

async function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Edit' });
}

test('a chart is changed in the chart editor, and saved with the dashboard', async () => {
  const { router } = await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Revenue' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1/charts/a'));

  const sql = (await screen.findByLabelText('SQL')) as HTMLTextAreaElement;
  expect(sql.value).toBe('SELECT city, total FROM t');
  expect((screen.getByLabelText('Chart name') as HTMLInputElement).value).toBe('Revenue');
  // It has the dashboard's results, so it needn't run. Its filters can be changed here.
  expect(await screen.findByRole('img')).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Filters/ })).toBeTruthy();
  expect(done().getAttribute('aria-disabled')).toBe('false');

  // Results from other SQL can't go back to the dashboard.
  fireEvent.change(sql, { target: { value: 'SELECT city, total FROM t2' } });
  await waitFor(() => expect(done().getAttribute('aria-disabled')).toBe('true'));
  fireEvent.click(done());
  expect(router.state.location.pathname).toBe('/dashboards/b1/charts/a');
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await waitFor(() => expect(done().getAttribute('aria-disabled')).toBe('false'));
  expect(api.runQuery).toHaveBeenCalledWith(
    { connectionId: 'c1', sql: 'SELECT city, total FROM t2' },
    expect.anything(),
  );
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Revenue, again' } });
  fireEvent.click(done());

  // Back on the dashboard, still editing, with the change in the draft.
  expect(await screen.findByRole('region', { name: 'Revenue, again' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  expect(api.getDashboard).toHaveBeenCalledTimes(1);
  await save();
  expect(sentCharts().map(({ id, title, sql: s }) => [id, title, s])).toEqual([
    ['a', 'Revenue, again', 'SELECT city, total FROM t2'],
  ]);
  expect(api.runChart).not.toHaveBeenCalled();
});

test('a dashboard chart’s filters are made in its editor, and saved with the dashboard', async () => {
  api.findFilters.mockResolvedValue({
    targets: [
      {
        target: 'main/where/created_at',
        place: 'main query',
        column: 'created_at',
        columnName: 'created_at',
        kind: FilterKind.DATE,
        writtenSql: "created_at >= '2026-01-01'",
        ranges: [],
      },
    ],
    unreadable: '',
  });
  const { router } = await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Revenue' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1/charts/a'));
  await waitFor(() => expect(api.findFilters).toHaveBeenCalled());

  // A chart already on the dashboard doesn't get filters by itself.
  fireEvent.click(await screen.findByRole('button', { name: 'Filters' }));
  const select = await screen.findByRole('combobox', { name: 'Filter for created_at in the main query' });
  expect((select as HTMLInputElement).value).toBe('Not a filter');
  fireEvent.click(select);
  fireEvent.click(await screen.findByRole('option', { name: 'New filter' }));
  await screen.findByRole('button', { name: 'Filters (1)' });

  fireEvent.click(done());
  expect(await screen.findByRole('region', { name: 'Revenue' })).toBeTruthy();
  await save();
  expect(sentCharts()[0]!.filters).toEqual([
    { id: expect.any(String), name: 'Created at', kind: FilterKind.DATE, targets: ['main/where/created_at'] },
  ]);
});

test('a new chart is written in the editor, and goes at the bottom', async () => {
  const { router } = await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'New chart' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1/charts/new'));

  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT city, total FROM orders' } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await screen.findByText('Oslo');
  // A title is needed.
  await waitFor(() => expect(done().getAttribute('aria-disabled')).toBe('true'));
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Orders' } });
  await waitFor(() => expect(done().getAttribute('aria-disabled')).toBe('false'));
  fireEvent.click(done());

  expect(await screen.findByRole('region', { name: 'Orders' })).toBeTruthy();
  await save();
  expect(sentCharts().map(({ id, title, place }) => [id, title, place])).toEqual([
    ['a', 'Revenue', { column: 0, row: 0, width: 16, height: 12 }],
    [expect.stringMatching(/^[0-9a-f-]{36}$/), 'Orders', { column: 0, row: 12, width: 16, height: 12 }],
  ]);
});

test('Cancel in the editor goes back without changing the chart', async () => {
  const { router } = await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Revenue' }));
  fireEvent.change(await screen.findByLabelText('Chart name'), { target: { value: 'Changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1'));
  expect(await screen.findByRole('region', { name: 'Revenue' })).toBeTruthy();
  // Nothing changed, so there's nothing to save.
  expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
});

test('the editor says which dashboard the chart is on, and its back arrow cancels', async () => {
  const { router } = await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'New chart' }));
  expect(await screen.findByText('Editing dashboard: Sales')).toBeTruthy();
  fireEvent.change(await screen.findByLabelText('Chart name'), { target: { value: 'New one' } });
  fireEvent.click(screen.getByRole('button', { name: 'Back to the dashboard' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1'));
  await screen.findByRole('region', { name: 'Revenue' });
  // Nothing was added.
  expect(screen.queryByRole('region', { name: 'New one' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
});

test('a saved chart is copied in, with its filters, and runs', async () => {
  await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy a saved chart…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Copy a saved chart' });
  const list = await within(dialog).findByRole('group', { name: 'Charts' });
  // Dashboards can't be copied in.
  expect(within(list).queryByText('Not a chart')).toBeNull();
  fireEvent.click(within(list).getByRole('button', { name: /Refunds/ }));

  const copy = await screen.findByRole('region', { name: 'Refunds' });
  expect(await within(copy).findByRole('img')).toBeTruthy();
  expect(api.getChart).toHaveBeenCalledWith({ id: 'k1' });
  // It isn't saved yet, so its SQL goes with the run.
  expect(api.runQuery).toHaveBeenCalledWith({ connectionId: 'c1', sql: 'SELECT city, total FROM refunds' });
  await save();
  const sent = sentCharts();
  expect(sent.map(({ id, title, sql }) => [id, title, sql])).toEqual([
    ['a', 'Revenue', 'SELECT city, total FROM t'],
    [expect.stringMatching(/^[0-9a-f-]{36}$/), 'Refunds', 'SELECT city, total FROM refunds'],
  ]);
  expect(sent[1]!.filters).toEqual([
    { id: 'x', name: 'Created at', kind: FilterKind.DATE, targets: ['main/where/created_at'] },
  ]);
});

test('a chart opened from its address loads the dashboard, runs the chart, and opens on Visualization', async () => {
  renderRoutes(
    [
      { path: '/dashboards/:dashboardId/charts/:chartId', element: <DashboardChartPage /> },
      { path: '/dashboards/:dashboardId', element: <p>Dashboard</p> },
    ],
    '/dashboards/b1/charts/a',
  );
  expect(await screen.findByDisplayValue('Revenue')).toBeTruthy();
  expect(screen.getByText('From the dashboard: Sales')).toBeTruthy();
  // Through the dashboard, as it shows it, which needs no Can query.
  expect(api.runDashboardChart).toHaveBeenCalledTimes(1);
  expect(api.runDashboardChart.mock.calls[0]![0]).toMatchObject({ dashboardId: 'b1', chartId: 'a' });
  expect(api.runQuery).not.toHaveBeenCalled();
  expect(screen.getByRole('tab', { name: 'Visualization' }).getAttribute('aria-selected')).toBe('true');
  // Unchanged, going back asks nothing.
  fireEvent.click(screen.getByRole('link', { name: 'Back to the dashboard' }));
  expect(await screen.findByText('Dashboard')).toBeTruthy();
});

test('a chart’s title opens it with the dashboard’s results and filter values, and it runs through the dashboard', async () => {
  const dashboard = (await api.getDashboard()).dashboard;
  dashboard.charts[0].sql = "SELECT city, total FROM t WHERE status = 'paid'";
  dashboard.charts[0].filters = [{ id: 's', name: 'Status', kind: FilterKind.TEXT, targets: ['main/where/status'] }];
  dashboard.filters = [
    {
      id: 'd-status',
      name: 'Status',
      kind: FilterKind.TEXT,
      links: [{ chartId: 'a', filterId: 's' }],
      startsAs: { value: { case: 'text', value: { values: ['paid'], exclude: false } } },
    },
  ];
  api.getDashboard.mockResolvedValue({ dashboard });
  renderDashboard();
  fireEvent.click(await screen.findByRole('link', { name: 'Revenue' }));
  expect(await screen.findByDisplayValue('Revenue')).toBeTruthy();
  // The dashboard's run and value come along, so it doesn't run again.
  expect(api.runDashboardChart).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: /^Status: / }).textContent).toContain('paid');

  // Using the chart's own value runs it again, through the dashboard, with the chart's values.
  fireEvent.click(screen.getByRole('button', { name: 'Use the chart’s own value for Status' }));
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(2));
  expect(api.runDashboardChart.mock.calls[1]![0]).toMatchObject({ dashboardId: 'b1', chartId: 'a', chartFilters: [] });
  expect(api.runQuery).not.toHaveBeenCalled();
});

test('leaving an opened chart with changes asks first, even for the dashboard', async () => {
  renderDashboard();
  fireEvent.click(await screen.findByRole('link', { name: 'Revenue' }));
  fireEvent.change(await screen.findByDisplayValue('Revenue'), { target: { value: 'Revenue by city' } });
  fireEvent.click(screen.getByRole('link', { name: 'Back to the dashboard' }));
  const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
  expect(within(dialog).getByText('Your changes to this chart will be lost.')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByRole('link', { name: 'Revenue' })).toBeTruthy();
});

test('in edit mode a chart’s title isn’t a link', async () => {
  renderDashboard();
  expect(await screen.findByRole('link', { name: 'Revenue' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Revenue' })).toBeNull());
});

test('a new chart is added only by editing the dashboard', async () => {
  renderRoutes(
    [
      { path: '/dashboards/:dashboardId/charts/:chartId', element: <DashboardChartPage /> },
      { path: '/dashboards/:dashboardId', element: <p>Dashboard</p> },
    ],
    '/dashboards/b1/charts/new',
  );
  expect(await screen.findByText('Open the dashboard and choose Edit to add a chart.')).toBeTruthy();
});

// Before the page has a width, a column and a row are about 33 pixels, gap included.
async function addAt(column: number, row: number, what: string) {
  const at = { clientX: column * 32.75 + 10, clientY: row * 33 + 10 };
  const grid = screen.getByTestId('grid-cells').parentElement!;
  fireEvent.pointerDown(grid, at);
  fireEvent.click(grid, at);
  fireEvent.click(await screen.findByRole('menuitem', { name: what }));
}

test('a new chart added from the grid goes there on Done, and Cancel adds nothing', async () => {
  const { router } = await startEditing();
  await addAt(20, 3, 'New chart');
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1'));
  await screen.findByRole('region', { name: 'Revenue' });
  expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);

  await addAt(20, 3, 'New chart');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT city, total FROM orders' } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await screen.findByText('Oslo');
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Orders' } });
  await waitFor(() => expect(done().getAttribute('aria-disabled')).toBe('false'));
  fireEvent.click(done());
  await screen.findByRole('region', { name: 'Orders' });
  await save();
  expect(sentCharts().map(({ title, place }) => [title, place])).toEqual([
    ['Revenue', { column: 0, row: 0, width: 16, height: 12 }],
    ['Orders', { column: 20, row: 0, width: 12, height: 12 }],
  ]);
});

test('a saved chart copied from the grid goes there', async () => {
  await startEditing();
  await addAt(18, 0, 'Copy a saved chart…');
  const dialog = await screen.findByRole('dialog', { name: 'Copy a saved chart' });
  const list = await within(dialog).findByRole('group', { name: 'Charts' });
  fireEvent.click(within(list).getByRole('button', { name: /Refunds/ }));
  await screen.findByRole('region', { name: 'Refunds' });
  await save();
  expect(sentCharts()[1]!.place).toEqual({ column: 18, row: 0, width: 14, height: 12 });
});

test('Save to the dashboard saves that chart alone, and goes back to the dashboard', async () => {
  api.updateDashboardChart.mockReset().mockImplementation(async ({ dashboardId, chart }) => {
    const { dashboard } = await api.getDashboard();
    return { dashboard: { ...dashboard, id: dashboardId, version: 3n, charts: [{ ...dashboard.charts[0], ...chart }] } };
  });
  const { router } = await openRevenue();
  fireEvent.change(screen.getByDisplayValue('Revenue'), { target: { value: 'Revenue by city' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save to the dashboard' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b1'));
  const { dashboardId, chart } = api.updateDashboardChart.mock.lastCall![0];
  expect([dashboardId, chart.id, chart.title, chart.sql, chart.connectionId]).toEqual([
    'b1',
    'a',
    'Revenue by city',
    'SELECT city, total FROM t',
    'c1',
  ]);
  expect(await screen.findByText('Saved to the dashboard')).toBeTruthy();
  expect(api.updateDashboard).not.toHaveBeenCalled();
});

test('Save to the dashboard says first which dashboard filters will no longer change the chart', async () => {
  const { dashboard } = await api.getDashboard();
  // Linked to a filter the chart no longer has, as after its SQL changed.
  dashboard.filters = [{ id: 'd-status', name: 'Status', kind: FilterKind.TEXT, links: [{ chartId: 'a', filterId: 'gone' }] }];
  api.getDashboard.mockResolvedValue({ dashboard });
  api.updateDashboardChart.mockReset().mockResolvedValue({ dashboard });
  await openRevenue();
  fireEvent.click(screen.getByRole('button', { name: 'Save to the dashboard' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save to the dashboard?' });
  expect(within(dialog).getByText('Status')).toBeTruthy();
  expect(api.updateDashboardChart).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save to the dashboard' }));
  await waitFor(() => expect(api.updateDashboardChart).toHaveBeenCalledTimes(1));
});

test('a chart that’s gone from the dashboard offers Save as a new chart', async () => {
  const { ConnectError, Code } = await import('@connectrpc/connect');
  api.updateDashboardChart.mockReset().mockRejectedValue(new ConnectError('gone', Code.NotFound));
  await openRevenue();
  fireEvent.click(screen.getByRole('button', { name: 'Save to the dashboard' }));
  const gone = await screen.findByRole('dialog', { name: 'This chart isn’t on the dashboard any more' });
  fireEvent.click(within(gone).getByRole('button', { name: 'Save as a new chart…' }));
  expect(await screen.findByRole('dialog', { name: 'Save as a new chart' })).toBeTruthy();
});

test('someone who can view the dashboard saves its chart as a new chart of their own', async () => {
  api.createChart.mockReset().mockImplementation(({ folderId, input }) =>
    Promise.resolve({ chart: { id: 'k9', folderId, version: 1n, access: FolderAccess.ADMIN, ...input } }),
  );
  const { router } = await openRevenue(FolderAccess.VIEWER);
  expect(screen.queryByRole('button', { name: 'Save to the dashboard' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save as a new chart…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Save as a new chart' });
  expect((within(dialog).getByLabelText(/Name/) as HTMLInputElement).value).toBe('Revenue');
  expect(await within(dialog).findByRole('button', { name: /My Folder/ })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/charts/k9'));
  const { folderId, input } = api.createChart.mock.lastCall![0];
  expect([folderId, input.name, input.sql]).toEqual(['m', 'Revenue', 'SELECT city, total FROM t']);
  // The dashboard is as it was.
  expect(api.updateDashboardChart).not.toHaveBeenCalled();
});
