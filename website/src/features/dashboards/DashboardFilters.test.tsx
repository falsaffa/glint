import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { FilterKind } from '../../gen/glint/v1/filter_pb';
import { renderRoutes } from '../../test-utils';
import { toProto } from '../filters/time';
import { DashboardPage } from './DashboardPage';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';

const api = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  runDashboardChart: vi.fn(),
  updateDashboard: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
  listDashboardFilterValues: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ dashboardClient: api, folderClient: api, filterClient: api }));
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

const config = '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}';

const chart = (id: string, title: string, column: number, filters: object[]) => ({
  id,
  title,
  description: '',
  connectionId: 'c1',
  query: `SELECT '${title}'`,
  config,
  place: { column, row: 0, width: 16, height: 12 },
  filters,
});

const revenue = chart('a', 'Revenue', 0, [
  { id: 'a-date', name: 'Created at', kind: FilterKind.DATE, targets: ['main/where/created_at'] },
  { id: 'a-status', name: 'Status', kind: FilterKind.TEXT, targets: ['main/where/status'] },
]);
const orders = chart('b', 'Orders', 16, [
  { id: 'b-date', name: 'Ordered at', kind: FilterKind.DATE, targets: ['main/where/ordered_at'] },
]);

const statusFilter = {
  id: 'd-status',
  name: 'Status',
  kind: FilterKind.TEXT,
  links: [{ chartId: 'a', filterId: 'a-status' }],
};

const sales = (filters: object[]) => ({
  dashboard: {
    id: 'b1',
    folderId: 'f',
    name: 'Sales',
    description: '',
    version: 2n, texts: [], access: FolderAccess.ADMIN,
    charts: [revenue, orders],
    filters,
  },
});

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
  window.history.replaceState(null, '', '/dashboards/b1');
  api.listFolders.mockReset().mockResolvedValue({ folders: [] });
  api.getDashboard.mockReset().mockResolvedValue(sales([statusFilter]));
  api.runDashboardChart.mockReset().mockResolvedValue(result);
  api.listDashboardFilterValues.mockReset().mockResolvedValue({ values: ['paid', 'sent'], more: false, fromColumn: true });
  api.updateDashboard
    .mockReset()
    .mockImplementation(({ id, version, input }) =>
      Promise.resolve({ dashboard: { id, folderId: 'f', version: version + 1n, ...input } }),
    );
});

afterEach(() => window.history.replaceState(null, '', '/'));

function renderPage() {
  return renderRoutes([{ path: '/dashboards/:dashboardId', element: <DashboardPage /> }], '/dashboards/b1');
}

const runs = () =>
  api.runDashboardChart.mock.calls.map(([r]) => ({
    chartId: r.chartId as string,
    filters: (
      r.filters as { filterId: string; value: { value: { case: string; value: { values?: string[] } } } }[]
    ).map((f) => [f.filterId, f.value.value.case, f.value.value.value.values]),
  }));

test('changing a filter’s value runs only its linked charts again, and is kept in the address', async () => {
  renderPage();
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(2));
  api.runDashboardChart.mockClear();

  fireEvent.click(await screen.findByRole('button', { name: 'Status: Each chart’s own' }));
  await waitFor(() =>
    // Through the saved dashboard, so it works for someone who can't see the SQL.
    expect(api.listDashboardFilterValues).toHaveBeenCalledWith({
      dashboardId: 'b1',
      chartId: 'a',
      target: 'main/where/status',
    }),
  );
  const values = screen.getByRole('combobox', { name: 'Values' });
  fireEvent.focus(values);
  fireEvent.click(values);
  fireEvent.change(values, { target: { value: 'paid' } });
  fireEvent.keyDown(values, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(1));
  expect(runs()).toEqual([{ chartId: 'a', filters: [['d-status', 'text', ['paid']]] }]);
  expect(await screen.findByRole('button', { name: 'Status: paid' })).toBeTruthy();
  // It isn't a change to the dashboard.
  expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(decodeURIComponent(window.location.search)).toBe('?f.d-status=in:["paid"]');

  // ✕ puts back the value it starts as.
  fireEvent.click(screen.getByRole('button', { name: 'Use the dashboard’s own value for Status' }));
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(2));
  expect(runs()[1]).toEqual({ chartId: 'a', filters: [] });
  expect(window.location.search).toBe('');
});

test('a link opens the dashboard with its values, and a filter starts as its own value', async () => {
  const lastWeek = { kind: 'relative', relative: 'last', count: 7, unit: 'day' } as const;
  api.getDashboard.mockResolvedValue(
    sales([
      statusFilter,
      {
        id: 'd-date',
        name: 'Order date',
        kind: FilterKind.DATE,
        links: [{ chartId: 'b', filterId: 'b-date' }],
        startsAs: { value: { case: 'time', value: toProto(lastWeek) } },
      },
    ]),
  );
  window.history.replaceState(null, '', '/dashboards/b1?f.d-status=not-in:["sent"]');
  renderPage();
  await waitFor(() => expect(api.runDashboardChart).toHaveBeenCalledTimes(2));
  expect(runs()).toEqual([
    { chartId: 'a', filters: [['d-status', 'text', ['sent']]] },
    { chartId: 'b', filters: [['d-date', 'time', undefined]] },
  ]);
  expect(screen.getByRole('button', { name: 'Status: Not sent' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Order date: Last 7 days' })).toBeTruthy();
});

test('a new filter starts linked to nothing, links only to filters of its kind, and is saved', async () => {
  api.getDashboard.mockResolvedValue(sales([]));
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add filter' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Date filter' }));

  // Its settings open, with nothing linked.
  expect(await screen.findByRole('button', { name: 'Settings for Date' })).toBeTruthy();
  expect(screen.getByText('Not linked to any chart')).toBeTruthy();
  const revenueDate = screen.getByRole('checkbox', { name: 'Revenue · Created at' });
  const ordersDate = screen.getByRole('checkbox', { name: 'Orders · Ordered at' });
  expect((revenueDate as HTMLInputElement).checked).toBe(false);
  expect((ordersDate as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByRole('checkbox', { name: 'Revenue · Status' })).toBeNull();

  // The first link names it, unless it was named already.
  fireEvent.click(revenueDate);
  expect(await screen.findByRole('button', { name: 'Settings for Created at' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Link all' }));
  expect((ordersDate as HTMLInputElement).checked).toBe(true);
  expect(within(screen.getByRole('region', { name: 'Orders' })).getByText('Linked to Created at')).toBeTruthy();

  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Order date' } });
  fireEvent.click(screen.getByRole('radio', { name: 'A value' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Last 30 days' }));

  // A second filter of another kind lists its own kind only.
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add filter' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Text filter' }));
  expect(await screen.findByRole('checkbox', { name: 'Revenue · Status' })).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: 'Revenue · Created at' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Move Text left' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));

  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.updateDashboard).toHaveBeenCalled());
  const sent = api.updateDashboard.mock.lastCall![0].input.filters;
  expect(sent).toEqual([
    expect.objectContaining({ name: 'Text', kind: FilterKind.TEXT, links: [], startsAs: undefined }),
    expect.objectContaining({
      name: 'Order date',
      kind: FilterKind.DATE,
      links: [
        { chartId: 'a', filterId: 'a-date' },
        { chartId: 'b', filterId: 'b-date' },
      ],
      startsAs: expect.objectContaining({ value: expect.objectContaining({ case: 'time' }) }),
    }),
  ]);
});

test('removing a chart removes its links', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(within(await screen.findByRole('region', { name: 'Revenue' })).getByText('Linked to Status')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Revenue' }));
  expect(await screen.findByText('Not linked to any chart')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.updateDashboard).toHaveBeenCalled());
  expect(api.updateDashboard.mock.lastCall![0].input.filters[0].links).toEqual([]);
});
