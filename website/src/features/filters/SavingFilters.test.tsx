import { FilterKind } from '../../gen/glint/v1/filter_pb';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { QueryPage, SavedChartPage } from '../query/QueryPage';
import { toProto, type TimeValue } from './time';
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
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  folderClient: api,
  chartClient: api,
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

const since2026: TimeValue = { kind: 'absolute', from: { value: '2026-01-01', inclusive: true }, to: null };
const sql = "SELECT city, count(*) AS total FROM orders WHERE created_at >= '2026-01-01' GROUP BY city";
const filterId = '0b6f2c1e-6f1a-4c55-9a39-5d1c2b7e8f10';

const main = {
  target: 'main/where/created_at',
  place: 'main query',
  column: 'created_at',
  columnName: 'created_at',
  written: toProto(since2026),
  writtenQuery: "created_at >= '2026-01-01'",
  ranges: [{ start: 0, end: 10 }],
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

const stored = (changes = {}) => ({
  id: 'k1',
  folderId: 'f',
  name: 'Orders',
  description: '',
  connectionId: 'c1',
  query: sql,
  config: '{"version": 1, "type": "pie", "slices": {"column": "city"}, "value": {"column": "total"}}',
  version: 3n, access: FolderAccess.ADMIN,
  filters: [{ id: filterId, name: 'Order date', targets: ['main/where/created_at'] }],
  ...changes,
});

beforeEach(() => {
  api.listConnections.mockReset().mockResolvedValue({
    connections: [
      {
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
      },
    ],
  });
  api.getSchema.mockReset().mockResolvedValue({ tables: [] });
  api.runQuery.mockReset().mockResolvedValue(result);
  api.runChart.mockReset().mockResolvedValue(result);
  api.findFilters.mockReset().mockResolvedValue({ targets: [main], unreadable: '' });
  api.listFolders.mockReset().mockResolvedValue({
    folders: [{ id: 'm', name: 'My Folder', parentId: '', private: true, myFolder: true, access: FolderAccess.ADMIN }],
  });
  api.getChart.mockReset().mockResolvedValue({ chart: stored() });
  api.createChart.mockReset();
  api.updateChart.mockReset();
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

function renderPage(path: string) {
  return renderRoutes(
    [
      { path: '/query/:connectionId?', element: <QueryPage /> },
      { path: '/charts/:chartId', element: <SavedChartPage /> },
    ],
    path,
  );
}

const saveButton = () => screen.findByRole('button', { name: 'Save' });

test('a new chart saves the filters switched on', async () => {
  api.createChart.mockImplementation(({ folderId, input }) =>
    Promise.resolve({ chart: { ...input, id: 'new', folderId, version: 1n, access: FolderAccess.ADMIN } }),
  );
  renderPage('/query/c1');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: sql } });
  fireEvent.click(screen.getByRole('tab', { name: 'Filters' }));
  fireEvent.click(await screen.findByRole('switch', { name: 'Filter by created_at in the main query' }));
  await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await screen.findByText('Oslo');
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Orders' } });

  await waitFor(async () => expect((await saveButton()).hasAttribute('disabled')).toBe(false));
  fireEvent.click(await saveButton());
  const dialog = await screen.findByRole('dialog', { name: 'Save chart' });
  await within(dialog).findByRole('button', { name: 'Folder: My Folder' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(api.createChart).toHaveBeenCalledTimes(1));
  expect(api.createChart.mock.calls[0]![0].input.filters).toEqual([
    expect.objectContaining({ name: 'Created at', kind: FilterKind.DATE, targets: ['main/where/created_at'] }),
  ]);
});

test('a saved chart opens with its filters, and a period runs it as saved without a change', async () => {
  renderPage('/charts/k1');
  expect(await screen.findByRole('button', { name: 'Order date: Since Jan 1, 2026' })).toBeTruthy();
  await waitFor(() => expect(api.runChart).toHaveBeenCalledWith({ chartId: 'k1', filters: [] }, expect.anything()));

  fireEvent.click(screen.getByRole('button', { name: 'Order date: Since Jan 1, 2026' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Last 30 days' }));
  await waitFor(() => expect(api.runChart).toHaveBeenCalledTimes(2));
  expect(api.runChart.mock.lastCall![0]).toEqual({
    chartId: 'k1',
    filters: [
      expect.objectContaining({
        filterId,
        value: { case: 'time', value: toProto({ kind: 'relative', relative: 'last', count: 30, unit: 'day' }) },
      }),
    ],
  });
  expect(api.runQuery).not.toHaveBeenCalled();
  // A period is for viewing: the chart has nothing to save, and the link keeps it.
  expect(screen.getByRole('button', { name: 'Saved' }).hasAttribute('disabled')).toBe(true);
  expect(new URLSearchParams(window.location.search).get(`f.${filterId}`)).toBe('last-30-day');
});

test('a link chooses the period', async () => {
  window.history.replaceState(null, '', `/charts/k1?f.${filterId}=this-month&f.gone=all`);
  renderPage('/charts/k1');
  expect(await screen.findByRole('button', { name: 'Order date: This month' })).toBeTruthy();
  await waitFor(() => expect(api.runChart).toHaveBeenCalledTimes(1));
  // A period for a filter the chart doesn't have is left out.
  expect(api.runChart.mock.lastCall![0].filters).toEqual([expect.objectContaining({ filterId })]);
});

test('changing a filter is a change to save, and Save sends it', async () => {
  api.updateChart.mockImplementation(({ id, input }) =>
    Promise.resolve({ chart: { ...stored(), ...input, id, version: 4n, access: FolderAccess.ADMIN } }),
  );
  renderPage('/charts/k1');
  await screen.findByRole('button', { name: 'Saved' });
  fireEvent.click(screen.getByRole('tab', { name: 'Filters' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), { target: { value: 'Ordered' } });

  await waitFor(async () => expect((await saveButton()).hasAttribute('disabled')).toBe(false));
  fireEvent.click(await saveButton());
  await screen.findByRole('button', { name: 'Saved' });
  expect(api.updateChart.mock.calls[0]![0].input.filters).toEqual([
    expect.objectContaining({ id: filterId, name: 'Ordered', targets: ['main/where/created_at'] }),
  ]);
});

test('switching a saved filter off is a change, and switching it back on isn’t', async () => {
  renderPage('/charts/k1');
  await screen.findByRole('button', { name: 'Saved' });
  fireEvent.click(screen.getByRole('tab', { name: 'Filters' }));
  const filter = await screen.findByRole('switch', { name: 'Filter by created_at in the main query' });
  expect((filter as HTMLInputElement).checked).toBe(true);
  fireEvent.click(filter);
  await waitFor(async () => expect((await saveButton()).hasAttribute('disabled')).toBe(false));
  fireEvent.click(filter);
  expect(await screen.findByRole('button', { name: 'Saved' })).toBeTruthy();
});

test('Save waits while a filter’s conditions aren’t in the SQL', async () => {
  renderPage('/charts/k1');
  await screen.findByRole('button', { name: 'Saved' });
  api.findFilters.mockResolvedValue({ targets: [], unreadable: '' });
  fireEvent.change(screen.getByLabelText('SQL'), {
    target: { value: 'SELECT city, count(*) AS total FROM orders GROUP BY city' },
  });

  const save = await saveButton();
  await waitFor(() => expect(save.getAttribute('aria-disabled')).toBe('true'));
  fireEvent.mouseEnter(save);
  expect(
    await screen.findByText('The filter “Order date” isn’t in the SQL any more. Fix it in the Filters tab first.'),
  ).toBeTruthy();
  fireEvent.click(save);
  expect(api.updateChart).not.toHaveBeenCalled();
});
