import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { DashboardPage } from './DashboardPage';
import { openDashboard } from './dashboardSlice';

const api = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  runDashboardChart: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ dashboardClient: api }));
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

const config = '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}';

const chart = (id: string, title: string, column: number, row: number, extra = {}) => ({
  id,
  title,
  description: '',
  connectionId: 'c1',
  sql: `SELECT '${title}'`,
  config,
  place: { column, row, width: 8, height: 6 },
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
  dashboard: { id: 'b1', folderId: 'f', name: 'Sales', description: 'Every week', version: 2n, charts },
});

beforeEach(() => {
  api.getDashboard
    .mockReset()
    .mockResolvedValue(
      sales([
        chart('a', 'Revenue', 0, 0, { description: 'By city, for the year' }),
        chart('b', 'Orders', 8, 0),
        chart('c', 'Refunds', 0, 6, { connectionId: '' }),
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
    { dashboardId: 'b1', chartId: 'a' },
    { dashboardId: 'b1', chartId: 'b' },
  ]);
  // Nothing can be changed outside edit mode.
  expect(screen.queryByRole('button', { name: /Remove|Resize|Move/ })).toBeNull();
});

test('places charts on the 16-column grid, floating up', async () => {
  api.getDashboard.mockResolvedValue(sales([chart('a', 'Revenue', 4, 3), chart('b', 'Orders', 0, 20)]));
  renderPage();
  await screen.findByRole('region', { name: 'Revenue' });
  const cell = (title: string) => box(title).parentElement!.style;
  expect(cell('Revenue').gridColumn).toBe('5 / span 8');
  expect(cell('Revenue').gridRow).toBe('1 / span 6');
  // Orders overlaps Revenue's columns, so it settles just below it.
  expect(cell('Orders').gridRow).toBe('7 / span 6');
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
