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
  listFilterValues: vi.fn(),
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
  api.listFilterValues.mockReset().mockResolvedValue({ values: [], more: false, fromColumn: false });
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

/** Opens the Filters panel, which is beside Visualize. */
function openFilters(name: string) {
  fireEvent.click(screen.getByRole('radio', { name: 'Visualize' }));
  fireEvent.click(screen.getByRole('button', { name }));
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

function ofKind(key: string, column: string, kind: FilterKind, written: object) {
  return {
    ...target(key, 'main query'),
    column,
    columnName: column,
    kind,
    written: undefined,
    writtenSql: `${column} …`,
    ...written,
  };
}

const status = ofKind('main/where/status', 'status', FilterKind.TEXT, {
  writtenText: { values: ['paid'], negated: false },
});
const total = ofKind('main/where/total', 'total', FilterKind.NUMBER, {
  writtenNumber: { from: { value: '10', inclusive: false } },
});
const isPaid = ofKind('main/where/is_paid', 'is_paid', FilterKind.BOOLEAN, { writtenBoolean: { value: true } });

test('a text filter offers the column’s values, and takes typed ones', async () => {
  api.findFilters.mockResolvedValue({ targets: [status], unreadable: '' });
  api.listFilterValues.mockResolvedValue({ values: ['paid', 'refunded', 'sent'], more: true, fromColumn: true });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);

  fireEvent.click(await screen.findByRole('button', { name: 'Status: paid' }));
  await waitFor(() =>
    expect(api.listFilterValues).toHaveBeenCalledWith({ connectionId: 'c1', sql, target: 'main/where/status' }),
  );
  expect(await screen.findByText('This column has more than 3 values. Type one that isn’t listed.')).toBeTruthy();
  const input = screen.getByRole('combobox', { name: 'Values' });
  fireEvent.focus(input);
  fireEvent.click(input);
  expect(await screen.findByRole('option', { name: 'refunded', hidden: true })).toBeTruthy();
  fireEvent.change(input, { target: { value: 'on hold, maybe' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.click(screen.getByRole('radio', { name: 'Is not one of' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().sql).toBe(sql);
  expect(lastRun().filters).toEqual([
    expect.objectContaining({
      targets: ['main/where/status'],
      name: 'Status',
      value: { case: 'text', value: expect.objectContaining({ values: ['paid', 'on hold, maybe'], negated: true }) },
    }),
  ]);
  expect(await screen.findByRole('button', { name: 'Status: Not paid, on hold, maybe' })).toBeTruthy();
});

test('a number filter takes a range', async () => {
  api.findFilters.mockResolvedValue({ targets: [total], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);

  fireEvent.click(await screen.findByRole('button', { name: 'Total: > 10' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Show rows where it’s' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Between' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'From' }), { target: { value: '20' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'To' }), { target: { value: '9.99' } });
  expect(screen.getByText('At least From')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByRole('textbox', { name: 'From' }), { target: { value: 'abc' } });
  expect(screen.getByText('Enter a number, such as 10 or 9.99')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'From' }), { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().filters?.[0]?.value).toEqual({
    case: 'number',
    value: expect.objectContaining({
      from: expect.objectContaining({ value: '5', inclusive: true }),
      to: expect.objectContaining({ value: '9.99', inclusive: true }),
    }),
  });
  expect(await screen.findByRole('button', { name: 'Total: 5 to 9.99' })).toBeTruthy();
});

test('a true/false filter can be true, false, or any', async () => {
  api.findFilters.mockResolvedValue({ targets: [isPaid], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);

  await choose('Is paid: True', 'False');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().filters?.[0]?.value).toEqual({ case: 'boolean', value: expect.objectContaining({ value: false }) });

  await choose('Is paid: False', 'Any');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  expect(lastRun().filters?.[0]?.value).toEqual({ case: 'any', value: expect.anything() });
  expect(await screen.findByRole('button', { name: 'Is paid: Any' })).toBeTruthy();
});

test('a filter only changes conditions of its own kind', async () => {
  api.findFilters.mockResolvedValue({ targets: [main, status], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await screen.findByRole('button', { name: 'Status: paid' });

  openFilters('Filters (2)');
  expect(await screen.findAllByText('Date')).toHaveLength(2);
  const select = await screen.findByRole('combobox', { name: 'Filter for status in the main query' });
  fireEvent.click(select);
  expect(await screen.findByRole('option', { name: 'Status' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: 'Created at' })).toBeNull();
});

test('conditions in a CTE wait to be chosen, and one filter can change several', async () => {
  api.findFilters.mockResolvedValue({ targets: [inCTE, main], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' });
  expect(within(screen.getByRole('group', { name: 'Chart filters' })).getAllByRole('button')).toHaveLength(1);

  openFilters('Filters (1)');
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
  openFilters('Filters (1)');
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
  openFilters('Filters');
  expect(await screen.findByText('Glint couldn’t read this SQL: syntax error.')).toBeTruthy();
});
