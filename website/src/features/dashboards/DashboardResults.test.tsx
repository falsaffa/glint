import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { renderRoutes } from '../../test-utils';
import { DashboardPage } from './DashboardPage';

const api = vi.hoisted(() => ({
  getDashboard: vi.fn(),
  runDashboardChart: vi.fn(),
  updateDashboard: vi.fn(),
  updateDashboardSettings: vi.fn(),
  createDashboard: vi.fn(),
  listFolders: vi.fn(),
  recordOpened: vi.fn(() => Promise.resolve({})),
  listShared: vi.fn(() => Promise.resolve({ items: [] as object[] })),
}));
vi.mock('../../api/clients', () => ({ dashboardClient: api, folderClient: api, searchClient: api }));
vi.mock('../../charts/EChart', () => ({
  default: ({ label }: { label: string }) => <div role="img" aria-label={label} />,
}));

const minutesAgo = (minutes: number) => timestampFromMs(Date.now() - minutes * 60_000);
/** How many minutes ago each chart's result is from. */
let ages: Record<string, number>;

const chart = (id: string, column: number) => ({
  id,
  title: `Chart ${id}`,
  description: '',
  connectionId: 'c1',
  query: 'SELECT 1',
  config: '{"version": 1, "type": "table"}',
  place: { column, row: 0, width: 16, height: 12 },
  filters: [],
});

const dashboard = (extra = {}) => ({
  dashboard: {
    id: 'b1',
    folderId: 'f',
    name: 'Sales',
    description: '',
    version: 2n,
    texts: [],
    access: FolderAccess.EDITOR,
    charts: [chart('a', 0), chart('b', 16)],
    filters: [],
    settings: {},
    defaultCacheMinutes: 15,
    ...extra,
  },
});

beforeEach(() => {
  ages = { a: 3, b: 12 };
  api.getDashboard.mockReset().mockResolvedValue(dashboard());
  api.updateDashboardSettings.mockReset().mockResolvedValue({});
  api.createDashboard.mockReset().mockResolvedValue({ dashboard: { id: 'b2' } });
  api.listFolders.mockReset().mockResolvedValue({
    folders: [{ id: 'f', name: 'Finance', parentId: '', private: false, myFolder: false, access: FolderAccess.EDITOR }],
  });
  api.runDashboardChart.mockReset().mockImplementation(async ({ chartId, refresh }: { chartId: string; refresh?: boolean }) => ({
    outcome: {
      case: 'result',
      value: { columns: [{ name: 'n', type: 'int8' }], rows: [{ values: [{ text: '1' }] }], truncated: false, durationMs: 1n },
    },
    ranAt: minutesAgo(refresh ? 0 : ages[chartId]!),
  }));
});
afterEach(() => vi.useRealTimers());

const open = () => renderRoutes([{ path: '/dashboards/:dashboardId', element: <DashboardPage /> }], '/dashboards/b1');

async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
  return within(await screen.findByRole('dialog', { name: 'Dashboard settings' }));
}

test('says how old the oldest chart’s results are, and Refresh asks for new ones', async () => {
  open();
  const said = await screen.findByText('Results from 12 minutes ago');
  fireEvent.mouseEnter(said);
  expect((await screen.findByRole('tooltip')).textContent).toMatch(/between .* and .*Results are kept for 15 minutes\. Refresh/);
  expect(api.runDashboardChart.mock.calls.some(([request]) => 'refresh' in request)).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Results from just now');
  expect(api.runDashboardChart.mock.calls.slice(2).map(([request]) => request)).toEqual([
    { dashboardId: 'b1', chartId: 'a', filters: [], refresh: true },
    { dashboardId: 'b1', chartId: 'b', filters: [], refresh: true },
  ]);
});

test('the age goes up while the page stays open', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  open();
  await screen.findByText('Results from 12 minutes ago');
  act(() => vi.advanceTimersByTime(3 * 60_000));
  expect(screen.getByText('Results from 15 minutes ago')).toBeTruthy();
});

test('a dashboard can keep results for a time of its own', async () => {
  open();
  const dialog = await openSettings();
  expect((dialog.getByRole('radio', { name: 'As Glint does, 15 minutes' }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(dialog.getByRole('radio', { name: 'For a time of its own' }));

  const amount = dialog.getByRole('textbox', { name: 'How long to keep results' });
  const save = dialog.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
  fireEvent.change(dialog.getByRole('combobox', { name: 'Minutes or hours' }), { target: { value: 'hours' } });
  // At most a day, and at least a minute.
  for (const wrong of ['25', '0', '']) {
    fireEvent.change(amount, { target: { value: wrong } });
    expect(dialog.getByText('Choose from 1 to 24')).toBeTruthy();
    expect(save.disabled).toBe(true);
  }
  fireEvent.change(amount, { target: { value: '6' } });
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.updateDashboardSettings).toHaveBeenCalledExactlyOnceWith({ dashboardId: 'b1', settings: { cacheMinutes: 360 } });

  // It opens as it was saved.
  const again = await openSettings();
  expect((again.getByRole('textbox', { name: 'How long to keep results' }) as HTMLInputElement).value).toBe('6');
});

test('a dashboard can keep nothing, and go back to the default', async () => {
  open();
  let dialog = await openSettings();
  fireEvent.click(dialog.getByRole('radio', { name: 'Don’t keep them' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.updateDashboardSettings).toHaveBeenLastCalledWith({ dashboardId: 'b1', settings: { cacheMinutes: 0 } });

  dialog = await openSettings();
  fireEvent.click(dialog.getByRole('radio', { name: 'As Glint does, 15 minutes' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.updateDashboardSettings).toHaveBeenLastCalledWith({ dashboardId: 'b1', settings: { cacheMinutes: undefined } });
});

test('settings that couldn’t be saved stay open, and say why', async () => {
  api.updateDashboardSettings.mockRejectedValue(new ConnectError('You can’t edit this dashboard.', Code.PermissionDenied));
  open();
  const dialog = await openSettings();
  fireEvent.click(dialog.getByRole('radio', { name: 'Don’t keep them' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  expect(await dialog.findByText('You can’t edit this dashboard.')).toBeTruthy();
});

test('someone who can’t edit the dashboard can refresh it, but not change its settings', async () => {
  api.getDashboard.mockResolvedValue(dashboard({ access: FolderAccess.VIEWER }));
  open();
  await screen.findByText('Results from 12 minutes ago');
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
});

test('Save as… gives the new dashboard the same settings', async () => {
  api.getDashboard.mockResolvedValue(dashboard({ settings: { cacheMinutes: 0 } }));
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Dashboard name' }), { target: { value: 'Sales now' } });
  api.updateDashboard.mockRejectedValue(new ConnectError('Someone else saved this dashboard.', Code.Aborted));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Save as…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Save as a new dashboard' }));
  await dialog.findByRole('button', { name: /Location: .*Finance/ });
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.createDashboard).toHaveBeenCalledOnce());
  expect(api.createDashboard.mock.lastCall![0]).toMatchObject({ folderId: 'f', settings: { cacheMinutes: 0 } });
});
