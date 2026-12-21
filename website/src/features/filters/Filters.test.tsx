import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { FilterKind } from '../../gen/glint/v1/filter_pb';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import { renderRoutes } from '../../test-utils';
import { QueryPage } from '../query/QueryPage';
import { toProto, type TimeValue } from './time';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  findFilters: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  filterClient: api,
}));
vi.mock('../query/SqlEditor', () => ({
  SqlEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

const since2026: TimeValue = { kind: 'absolute', from: { value: '2026-01-01', inclusive: true }, to: null };

function target(key: string, place: string) {
  return {
    target: key,
    place,
    column: 'created_at',
    columnName: 'created_at',
    written: toProto(since2026),
    writtenSql: "created_at >= '2026-01-01'",
    ranges: [{ start: 0, end: 10 }],
  };
}

const main = target('main/where/created_at', 'main query');
const inCTE = target('main/cte:r/where/created_at', 'CTE r');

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
  api.runQuery.mockReset().mockResolvedValue({
    outcome: {
      case: 'result',
      value: { columns: [{ name: 'n', type: 'int8' }], rows: [], truncated: false, durationMs: 1n },
    },
  });
  api.findFilters.mockReset().mockResolvedValue({ targets: [main], unreadable: '' });
});

const sql = "SELECT count(*) AS n FROM orders WHERE created_at >= '2026-01-01'";

async function writeSql(text: string) {
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: text } });
}

function lastRun() {
  return api.runQuery.mock.lastCall![0] as {
    sql: string;
    filters?: { targets: string[]; value: { value: unknown } }[];
  };
}

async function choose(chip: string, period: string) {
  fireEvent.click(await screen.findByRole('button', { name: chip }));
  fireEvent.click(await screen.findByRole('button', { name: period }));
}

test('finds a time condition and changes its period without changing the SQL', async () => {
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);

  expect(await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' })).toBeTruthy();
  expect(api.findFilters).toHaveBeenLastCalledWith({ connectionId: 'c1', sql }, expect.anything());

  await choose('Created at: Since Jan 1, 2026', 'Last 30 days');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().sql).toBe(sql);
  expect(lastRun().filters).toEqual([
    expect.objectContaining({
      targets: ['main/where/created_at'],
      value: { case: 'time', value: toProto({ kind: 'relative', relative: 'last', count: 30, unit: 'day' }) },
    }),
  ]);
  expect(await screen.findByRole('button', { name: 'Created at: Last 30 days' })).toBeTruthy();
  expect((screen.getByLabelText('SQL') as HTMLTextAreaElement).value).toBe(sql);

  fireEvent.click(screen.getByRole('button', { name: 'Use the chart’s own period for Created at' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  expect(lastRun().filters).toBeUndefined();
  expect(await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' })).toBeTruthy();
});

test('only date conditions are offered here for now', async () => {
  const status = {
    ...target('main/where/status', 'main query'),
    column: 'status',
    columnName: 'status',
    kind: FilterKind.TEXT,
  };
  api.findFilters.mockResolvedValue({ targets: [status, main], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' });
  expect(within(screen.getByRole('group', { name: 'Chart filters' })).getAllByRole('button')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy();
});

test('conditions in a CTE wait to be chosen, and one filter can change several', async () => {
  api.findFilters.mockResolvedValue({ targets: [inCTE, main], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' });
  expect(within(screen.getByRole('group', { name: 'Chart filters' })).getAllByRole('button')).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: 'Filters (1)' }));
  const cte = await screen.findByRole('combobox', { name: 'Filter for created_at in the CTE r' });
  expect((cte as HTMLInputElement).value).toBe('Not a filter');
  fireEvent.click(cte);
  fireEvent.click(await screen.findByRole('option', { name: 'Created at' }));
  await waitFor(() => expect((cte as HTMLInputElement).value).toBe('Created at'));

  // Renaming applies to the chip.
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Order date' } });
  await choose('Order date: Since Jan 1, 2026', 'This month');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalled());
  expect(lastRun().filters?.[0]?.targets).toEqual(['main/where/created_at', 'main/cte:r/where/created_at']);
});

test('a filter whose conditions leave the SQL says so, and won’t run without them', async () => {
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await choose('Created at: Since Jan 1, 2026', 'Last 7 days');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));

  api.findFilters.mockResolvedValue({ targets: [], unreadable: '' });
  await writeSql('SELECT count(*) AS n FROM orders');
  fireEvent.click(screen.getByRole('button', { name: 'Filters (1)' }));
  expect(await screen.findByText('Not found in the SQL. Put its conditions back, or remove it.')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  expect(await screen.findByText(/The filter “Created at” isn’t in the SQL any more/)).toBeTruthy();
  expect(api.runQuery).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: 'Remove the filter Created at' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Chart filters' })).toBeNull());
});

test('says why it can’t look for filters', async () => {
  api.findFilters.mockResolvedValue({ targets: [], unreadable: 'Glint couldn’t read this SQL: syntax error.' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql('SELECT FROM WHERE');
  await waitFor(() => expect(api.findFilters).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  expect(await screen.findByText('Glint couldn’t read this SQL: syntax error.')).toBeTruthy();
});
