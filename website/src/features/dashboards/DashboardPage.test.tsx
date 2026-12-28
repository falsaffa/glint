import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';

import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { DashboardPage } from './DashboardPage';
import { openDashboard } from './dashboardSlice';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { SearchKind } from '../../gen/glint/v1/search_pb';

const api = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  runDashboardChart: vi.fn(),
  updateDashboard: vi.fn(),
  createDashboard: vi.fn(),
  listFolders: vi.fn(),
  recordOpened: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
}));
vi.mock('../../api/clients', () => ({ dashboardClient: api, folderClient: api, searchClient: api }));
const drawn = vi.hoisted(() => vi.fn());
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));
// Counts what the grid draws again, before a chart can tell that nothing in it changed.
vi.mock('../../charts/Chart', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../charts/Chart')>();
  return {
    ...original,
    Chart: (props: ComponentProps<typeof original.Chart>) => {
      drawn();
      return <original.Chart {...props} />;
    },
  };
});

const config = '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}';

const chart = (id: string, title: string, column: number, row: number, extra = {}) => ({
  id,
  title,
  description: '',
  connectionId: 'c1',
  query: `SELECT '${title}'`,
  config,
  place: { column, row, width: 16, height: 12 },
  filters: [],
  ...extra,
});

const result = (rows: string[][]) => ({
  outcome: {
    case: 'result',
    value: {
      columns: [
        { name: 'city', type: 'text' },
        { name: 'total', type: 'int8' },
      ],
      rows: rows.map((values) => ({ values: values.map((text) => ({ text })) })),
      truncated: false,
      durationMs: 1n,
    },
  },
});

const sales = (charts: object[]) => ({
  dashboard: { id: 'b1', folderId: 'f', name: 'Sales', description: 'Every week', version: 2n, texts: [], access: FolderAccess.ADMIN, charts, filters: [] },
});

beforeEach(() => {
  api.updateDashboard.mockReset();
  api.createDashboard.mockReset();
  api.recordOpened.mockReset().mockResolvedValue({});
  api.listFolders.mockReset().mockResolvedValue({
    folders: [
      { id: 'm', name: 'My Folder', parentId: '', private: true, myFolder: true, access: FolderAccess.ADMIN },
      { id: 'f', name: 'Finance', parentId: '', private: false, myFolder: false, access: FolderAccess.ADMIN },
    ],
  });
  api.getDashboard
    .mockReset()
    .mockResolvedValue(
      sales([
        chart('a', 'Revenue', 0, 0, { description: 'By city, for the year' }),
        chart('b', 'Orders', 16, 0),
        chart('c', 'Refunds', 0, 12, { connectionId: '' }),
      ]),
    );
  api.runDashboardChart
    .mockReset()
    .mockImplementation(({ chartId }) =>
      Promise.resolve(
        chartId === 'b'
          ? { outcome: { case: 'error', value: { message: 'relation "orders" does not exist' } } }
          : result([['Oslo', '1']]),
      ),
    );
});

function renderPage(path = '/dashboards/b1') {
  return renderRoutes(
    [
      { path: '/dashboards/:dashboardId', element: <DashboardPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    path,
  );
}

const box = (title: string) => screen.getByRole('region', { name: title });

test('shows each chart with its title and description, each run on the server', async () => {
  renderPage();
  expect(await screen.findByRole('heading', { name: 'Sales' })).toBeTruthy();
  expect(screen.getByText('Every week')).toBeTruthy();

  expect(await within(box('Revenue')).findByRole('img')).toBeTruthy();
  expect(within(box('Revenue')).getByText('By city, for the year')).toBeTruthy();
  // One chart failing doesn't stop the others.
  expect(await within(box('Orders')).findByText('relation "orders" does not exist')).toBeTruthy();
  expect(within(box('Refunds')).getByText(/database connection was deleted/)).toBeTruthy();

  // The server reads the SQL itself, and a chart with no database isn't run.
  expect(api.runDashboardChart.mock.calls.map(([request]) => request)).toEqual([
    { dashboardId: 'b1', chartId: 'a', filters: [] },
    { dashboardId: 'b1', chartId: 'b', filters: [] },
  ]);
  // Search lists it under Recently opened.
  expect(api.recordOpened).toHaveBeenCalledExactlyOnceWith({ kind: SearchKind.DASHBOARD, id: 'b1' });
  // Nothing can be changed outside edit mode.
  expect(screen.queryByRole('button', { name: /Remove|Resize|Move/ })).toBeNull();
});

test('places charts on the 32-column grid, floating up', async () => {
  api.getDashboard.mockResolvedValue(sales([chart('a', 'Revenue', 8, 6), chart('b', 'Orders', 0, 40)]));
  renderPage();
  await screen.findByRole('region', { name: 'Revenue' });
  const cell = (title: string) => box(title).parentElement!.style;
  expect(cell('Revenue').gridColumn).toBe('9 / span 16');
  expect(cell('Revenue').gridRow).toBe('1 / span 12');
  // Orders overlaps Revenue's columns, so it settles just below it.
  expect(cell('Orders').gridRow).toBe('13 / span 12');
});

test('says when a query returns no rows', async () => {
  api.getDashboard.mockResolvedValue(sales([chart('a', 'Revenue', 0, 0)]));
  api.runDashboardChart.mockResolvedValue(result([]));
  renderPage();
  expect(await within(await screen.findByRole('region', { name: 'Revenue' })).findByText(/no rows/)).toBeTruthy();
});

test('runs at most 4 charts at once', async () => {
  const charts = Array.from({ length: 6 }, (_, i) => chart(`k${i}`, `Chart ${i}`, (i % 2) * 8, i * 6));
  api.getDashboard.mockResolvedValue(sales(charts));
  const pending: (() => void)[] = [];
  api.runDashboardChart.mockImplementation(
    () => new Promise((resolve) => pending.push(() => resolve(result([['Oslo', '1']])))),
  );
  renderPage();
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(4));
  await act(async () => pending.shift()!());
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(5));
  await act(async () => {
    for (const finish of pending.splice(0)) {
      finish();
    }
  });
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(6));
});

test('Refresh runs the charts again, and so does each visit', async () => {
  const { router } = renderPage();
  await within(await screen.findByRole('region', { name: 'Revenue' })).findByRole('img');
  expect(api.runDashboardChart).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(4));

  await act(() => router.navigate('/browse'));
  await act(() => router.navigate('/dashboards/b1'));
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(6));
  expect(api.getDashboard).toHaveBeenCalledTimes(2);
});

test('a cancelled open doesn’t count, even when its answer comes after the next one starts', async () => {
  // As StrictMode does in development: open, cancel, and open again at once.
  const store = createStore();
  store.dispatch(openDashboard('b1')).abort();
  await store.dispatch(openDashboard('b1'));
  expect(store.getState().dashboard.error).toBeNull();
  expect(store.getState().dashboard.saved?.name).toBe('Sales');
});

test('says why a dashboard can’t be opened', async () => {
  const { ConnectError, Code } = await import('@connectrpc/connect');
  api.getDashboard.mockRejectedValue(new ConnectError('This dashboard doesn’t exist any more.', Code.NotFound));
  renderPage();
  expect(await screen.findByText('This dashboard doesn’t exist any more.')).toBeTruthy();
});

// Saving echoes the dashboard back, a version on, with ids of its own for new charts, which come with made-up ones.
const madeUp = /^[0-9a-f-]{36}$/;
function saveEchoes() {
  api.updateDashboard.mockImplementation(({ id, version, input }) =>
    Promise.resolve({
      dashboard: {
        id,
        folderId: 'f',
        version: version + 1n,
        ...input,
        charts: input.charts.map((c: { id: string }, i: number) => ({
          ...c,
          id: madeUp.test(c.id) ? `saved-${i}` : c.id,
        })),
      },
    }),
  );
}

async function startEditing() {
  const view = renderPage();
  await within(await screen.findByRole('region', { name: 'Revenue' })).findByRole('img');
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  await screen.findByRole('button', { name: 'Move Revenue' });
  return view;
}

const places = () =>
  (api.updateDashboard.mock.lastCall![0].input.charts as { title: string; place: object }[]).map(({ title, place }) => [
    title,
    place,
  ]);

test('edit mode moves and resizes charts with the keyboard, and Save saves the layout', async () => {
  saveEchoes();
  await startEditing();
  // Outside edit mode there were no handles; now each chart has them.
  expect(screen.getByRole('button', { name: 'Resize Orders' })).toBeTruthy();
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save.hasAttribute('disabled')).toBe(true);

  // Orders moves left onto Revenue, which it pushes down, and Refunds with it.
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Orders' }), { key: 'ArrowLeft' });
  fireEvent.keyDown(screen.getByRole('button', { name: 'Resize Revenue' }), { key: 'ArrowDown' });
  await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false));
  fireEvent.change(screen.getByRole('textbox', { name: 'Dashboard name' }), { target: { value: 'Sales 2026' } });
  fireEvent.click(save);

  await screen.findByRole('button', { name: 'Edit' });
  const sent = api.updateDashboard.mock.lastCall![0];
  expect([sent.id, sent.version, sent.input.name]).toEqual(['b1', 2n, 'Sales 2026']);
  expect(places()).toEqual([
    ['Revenue', { column: 0, row: 12, width: 16, height: 13 }],
    ['Orders', { column: 15, row: 0, width: 16, height: 12 }],
    ['Refunds', { column: 0, row: 25, width: 16, height: 12 }],
  ]);
  expect(screen.getByRole('heading', { name: 'Sales 2026' })).toBeTruthy();
  // Saving doesn't run the charts again.
  expect(api.runDashboardChart).toHaveBeenCalledTimes(2);
});

test('E starts editing and S saves, but not while typing in a field', async () => {
  saveEchoes();
  renderPage();
  await within(await screen.findByRole('region', { name: 'Revenue' })).findByRole('img');
  // Outside edit mode, the grid's cells have no outlines.
  expect(screen.queryAllByTestId('grid-cells')).toHaveLength(0);

  fireEvent.keyDown(document.body, { key: 'e' });
  await screen.findByRole('button', { name: 'Move Revenue' });
  // Every cell is outlined, down to six empty rows below the charts, which use 24.
  expect(screen.getByTestId('grid-cells').dataset.rows).toBe(String(24 + 6));

  // Nothing changed, so S has nothing to save.
  fireEvent.keyDown(document.body, { key: 's' });
  const name = screen.getByRole('textbox', { name: 'Dashboard name' });
  fireEvent.change(name, { target: { value: 'Sales 2026' } });
  // An S typed into the name is just a letter.
  fireEvent.keyDown(name, { key: 's' });
  fireEvent.keyDown(document.body, { key: 's', metaKey: true });
  expect(api.updateDashboard).not.toHaveBeenCalled();

  fireEvent.keyDown(document.body, { key: 's' });
  await screen.findByRole('button', { name: 'Edit' });
  expect(api.updateDashboard).toHaveBeenCalledTimes(1);
  expect(api.updateDashboard.mock.lastCall![0].input.name).toBe('Sales 2026');
  expect(screen.queryAllByTestId('grid-cells')).toHaveLength(0);
});

test('dragging a chart shows where it will land, and drops it there', async () => {
  saveEchoes();
  await startEditing();
  const handle = screen.getByRole('button', { name: 'Move Orders' });
  // Before the page has a width, a column and a row are each about 33 pixels, gap included.
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500, clientY: 100 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500 - 33 * 16, clientY: 100 + 33 * 14 });
  const shadow = await screen.findByTestId('landing-shadow');
  // Dropped onto Refunds, below Revenue, it floats up to just under Revenue, and pushes Refunds down.
  expect(shadow.style.gridColumn).toBe('1 / span 16');
  expect(shadow.style.gridRow).toBe('13 / span 12');
  expect(box('Refunds').parentElement!.style.gridRow).toBe('25 / span 12');
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: 500 - 33 * 16, clientY: 100 + 33 * 14 });
  expect(screen.queryByTestId('landing-shadow')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Edit' });
  expect(places()).toEqual([
    ['Revenue', { column: 0, row: 0, width: 16, height: 12 }],
    ['Orders', { column: 0, row: 12, width: 16, height: 12 }],
    ['Refunds', { column: 0, row: 24, width: 16, height: 12 }],
  ]);
});

// A busy dashboard would be slow otherwise. How fast it is in a real browser is tested in e2e/speed.
test('dragging a chart doesn’t draw any chart again until it’s dropped', async () => {
  await startEditing();
  await screen.findByRole('img');
  for (const kind of ['Move', 'Resize']) {
    const handle = screen.getByRole('button', { name: `${kind} Revenue` });
    drawn.mockClear();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500, clientY: 300 });
    // Only the one that's picked up, which now looks different.
    expect(drawn.mock.calls.length).toBeLessThanOrEqual(1);
    drawn.mockClear();
    for (let i = 1; i <= 8; i++) {
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 500 - 33 * i, clientY: 300 + 33 * i });
    }
    expect(screen.queryByTestId('landing-shadow')).not.toBeNull();
    expect(drawn).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 500, clientY: 300 });
  }
});

test('duplicates and removes charts, and a copy gets its id from the server', async () => {
  saveEchoes();
  await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate Revenue' }));
  // The copy shows the original's results straight away.
  expect(await within(await screen.findByRole('region', { name: 'Revenue (copy)' })).findByRole('img')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Orders' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Orders' })).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByRole('button', { name: 'Edit' });
  const charts = api.updateDashboard.mock.lastCall![0].input.charts as { id: string; title: string; query: string }[];
  expect(charts.map(({ id, title }) => [id, title])).toEqual([
    ['a', 'Revenue'],
    ['c', 'Refunds'],
    [expect.stringMatching(/^[0-9a-f-]{36}$/), 'Revenue (copy)'],
  ]);
  expect(charts[2]!.query).toBe(charts[0]!.query);
  expect(charts[0]!.query).toBeTruthy();
  // The saved copy keeps its results under its new id.
  expect(within(box('Revenue (copy)')).getByRole('img')).toBeTruthy();
});

test('Cancel asks before dropping changes', async () => {
  await startEditing();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  // With no changes, it just stops editing.
  await screen.findByRole('button', { name: 'Edit' });

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.keyDown(await screen.findByRole('button', { name: 'Move Orders' }), { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  const dialog = await screen.findByRole('dialog', { name: 'Discard changes?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
  await screen.findByRole('button', { name: 'Edit' });
  expect(box('Orders').parentElement!.style.gridRow).toBe('1 / span 12');
  expect(api.updateDashboard).not.toHaveBeenCalled();
});

test('offers Save as… when someone else saved first', async () => {
  const { ConnectError, Code } = await import('@connectrpc/connect');
  api.updateDashboard.mockRejectedValue(new ConnectError('Someone else saved this dashboard.', Code.Aborted));
  api.createDashboard.mockResolvedValue({ dashboard: { id: 'b2' } });
  const { router } = await startEditing();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Orders' }), { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const conflict = await screen.findByRole('dialog', { name: 'Someone else saved this dashboard' });
  fireEvent.click(within(conflict).getByRole('button', { name: 'Save as…' }));

  const dialog = await screen.findByRole('dialog', { name: 'Save as a new dashboard' });
  expect((within(dialog).getByLabelText(/Name/) as HTMLInputElement).value).toBe('Sales (copy)');
  expect(await within(dialog).findByRole('button', { name: 'Location: Organization › Finance' })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/b2'));
  const { folderId, input } = api.createDashboard.mock.lastCall![0];
  expect([folderId, input.name, input.charts.length]).toEqual(['f', 'Sales (copy)', 3]);
});

test('warns when someone else saved first, and Save anyway saves over them', async () => {
  const { ConnectError, Code } = await import('@connectrpc/connect');
  api.updateDashboard
    .mockRejectedValueOnce(new ConnectError('Someone else saved this dashboard.', Code.Aborted))
    .mockImplementationOnce(({ id, version, input }) =>
      Promise.resolve({ dashboard: { id, folderId: 'f', version: version + 1n, access: FolderAccess.ADMIN, ...input } }),
    );
  await startEditing();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Orders' }), { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const conflict = await screen.findByRole('dialog', { name: 'Someone else saved this dashboard' });
  expect(conflict.textContent).toContain('Saving yours will overwrite their changes. Do you want to continue?');
  fireEvent.click(within(conflict).getByRole('button', { name: 'Save anyway' }));
  await waitFor(() => expect(api.updateDashboard).toHaveBeenCalledTimes(2));
  expect(api.updateDashboard.mock.calls.map(([req]) => req.overwrite)).toEqual([false, true]);
  expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('asks before leaving with unsaved changes', async () => {
  const { router } = await startEditing();
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Orders' }), { key: 'ArrowDown' });
  await act(() => router.navigate('/browse'));
  const dialog = await screen.findByRole('dialog', { name: 'Leave without saving?' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(router.state.location.pathname).toBe('/dashboards/b1');

  await act(() => router.navigate('/browse'));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Elsewhere')).toBeTruthy();
});

test('a new dashboard opens in edit mode', async () => {
  api.getDashboard.mockResolvedValue(sales([]));
  renderRoutes([{ path: '/dashboards/:dashboardId', element: <DashboardPage /> }], {
    pathname: '/dashboards/b1',
    state: { edit: true },
  });
  expect(await screen.findByRole('textbox', { name: 'Dashboard name' })).toBeTruthy();
});

test('each button at the top is an icon, and its tooltip says what it does', async () => {
  api.getDashboard.mockResolvedValue(sales([chart('a', 'Revenue', 0, 0)]));
  renderPage();
  await screen.findByRole('button', { name: 'Edit' });
  for (const [name, tooltip] of [
    ['Share…', 'Share…'],
    ['Refresh', 'Refresh'],
    ['Settings', 'Settings'],
    ['Edit', 'Edit (E)'],
  ] as const) {
    const button = screen.getByRole('button', { name });
    expect(button.textContent).toBe('');
    fireEvent.mouseEnter(button);
    expect((await screen.findByRole('tooltip', { name: tooltip })).textContent).toBe(tooltip);
    fireEvent.mouseLeave(button);
  }
});

test('with Viewer access, Edit says why it’s off, and E does nothing', async () => {
  const viewing = sales([chart('a', 'Revenue', 0, 0)]);
  viewing.dashboard.access = FolderAccess.VIEWER;
  api.getDashboard.mockResolvedValue(viewing);
  renderPage();
  await within(await screen.findByRole('region', { name: 'Revenue' })).findByRole('img');
  const edit = screen.getByRole('button', { name: 'Edit' });
  expect(edit.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(edit);
  fireEvent.keyDown(document.body, { key: 'e' });
  expect(screen.queryByRole('button', { name: 'Move Revenue' })).toBeNull();
  fireEvent.mouseEnter(edit);
  expect(await screen.findByText('You can only view this dashboard.')).toBeTruthy();
});

test('an arrow beside the name goes back to the dashboard’s folder', async () => {
  api.getDashboard.mockResolvedValue(sales([]));
  const { router } = renderPage();
  const back = await screen.findByRole('link', { name: /^Back to/ });
  fireEvent.click(back);
  await waitFor(() => expect(router.state.location.pathname).toBe('/browse/f'));
});

test('a dashboard shared on its own goes back to Shared with me, and has Share…', async () => {
  const shared = sales([]);
  shared.dashboard = { ...shared.dashboard, folderId: '', access: FolderAccess.VIEWER };
  api.getDashboard.mockResolvedValue(shared);
  const { router } = renderPage();
  expect(await screen.findByRole('button', { name: 'Share…' })).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'Back to Shared with me' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/browse/shared'));
});
