import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { hasChanges } from './changes';
import { QueryPage, ShownChartPage } from './QueryPage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  findFilters: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(() => Promise.resolve({ items: [] })),
  getShownChart: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  folderClient: api,
  chartClient: api,
  filterClient: api,
}));
vi.mock('./SqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock('../../charts/EChart', () => ({ default: ({ label }: { label: string }) => <div role="img" aria-label={label} /> }));

const connection = (id: string, name: string) => ({
  id,
  name,
  host: 'db',
  port: 5432,
  database: 'shop',
  username: 'reader',
  sslMode: 2,
  syncState: SyncState.SUCCEEDED,
  syncError: '',
  syncedAt: timestampFromMs(0),
});

beforeEach(() => {
  for (const method of Object.values(api)) {
    method.mockReset();
  }
  api.listConnections.mockResolvedValue({ connections: [connection('c1', 'Shop'), connection('c2', 'Warehouse')] });
  api.getSchema.mockResolvedValue({ tables: [] });
  api.findFilters.mockResolvedValue({ targets: [], unreadable: '' });
  api.listFolders.mockResolvedValue({ folders: [] });
  api.listShared.mockResolvedValue({ items: [] });
  api.runQuery.mockResolvedValue({
    outcome: {
      case: 'result',
      value: {
        columns: [
          { name: 'region', type: 'text' },
          { name: 'total', type: 'int8' },
        ],
        rows: [{ values: [{ text: 'North' }, { text: '10' }] }],
        truncated: false,
        durationMs: 1n,
      },
    },
  });
  api.getShownChart.mockResolvedValue({
    chart: {
      name: 'Sales by region',
      connectionId: 'c2',
      query: 'SELECT region, total FROM sales',
      config: '{"version": 1, "type": "pie", "slices": {"column": "region"}, "value": {"column": "total"}}',
    },
  });
});

const open = () =>
  renderRoutes(
    [
      { path: '/shown/:shownId', element: <ShownChartPage /> },
      { path: '/query/:connectionId?', element: <QueryPage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ],
    '/shown/s1',
  );

test('a link from an AI app opens its chart in the editor, and runs it on its database', async () => {
  const { store, router } = open();
  expect(await screen.findByRole('img', { name: /A pie chart of total by region/ })).toBeTruthy();
  expect(api.getShownChart).toHaveBeenCalledWith({ id: 's1' }, expect.anything());
  expect(api.runQuery.mock.calls[0]![0]).toMatchObject({ connectionId: 'c2', query: 'SELECT region, total FROM sales' });
  // It isn't saved, so it can be.
  expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();

  // Nothing is lost by leaving: the link still opens it.
  expect(hasChanges(store.getState())).toBe(false);
  await act(() => router.navigate('/elsewhere'));
  expect(await screen.findByText('Elsewhere')).toBeTruthy();
  // A new chart starts empty, not with this one.
  await act(() => router.navigate('/query'));
  expect((await screen.findByLabelText<HTMLTextAreaElement>('SQL')).value).toBe('');
});

test('leaving asks first once it’s changed', async () => {
  const { store, router } = open();
  await screen.findByRole('img', { name: /A pie chart/ });
  fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT 1' } });
  expect(hasChanges(store.getState())).toBe(true);
  await act(() => router.navigate('/query'));
  expect(await screen.findByText('Leave without saving?')).toBeTruthy();
});

test('a link that no longer works says so', async () => {
  api.getShownChart.mockRejectedValue(new ConnectError('This link doesn’t open a chart.', Code.NotFound));
  open();
  expect(await screen.findByText(/This link doesn’t open a chart/)).toBeTruthy();
  await waitFor(() => expect(api.runQuery).not.toHaveBeenCalled());
});
