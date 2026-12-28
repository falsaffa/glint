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
// ECharts needs a canvas. This shows what would be drawn instead.
vi.mock('../../charts/EChart', () => ({ default: ({ label }: { label: string }) => <div role="img" aria-label={label} /> }));
vi.mock('../query/SqlEditor', () => ({
  SqlEditor: ({ value, onChange, highlighted }: { value: string; onChange: (value: string) => void; highlighted: unknown }) => (
    <textarea
      aria-label="SQL"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-highlighted={JSON.stringify(highlighted)}
    />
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
    writtenQuery: "created_at >= '2026-01-01'",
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
    query: string;
    filters?: { targets: string[]; value: { value: unknown } }[];
  };
}

/** Opens the Filters tab, and switches on the filter for a column in the main query. */
async function switchOn(column: string) {
  fireEvent.click(await screen.findByRole('tab', { name: 'Filters' }));
  fireEvent.click(await screen.findByRole('switch', { name: `Filter by ${column} in the main query` }));
}

/** The conditions listed in the Filters tab, in order. */
function cards() {
  return within(screen.getByRole('tabpanel', { name: 'Filters' }))
    .getAllByRole('group')
    .map((card) => card.getAttribute('aria-label'));
}

async function choose(chip: string, period: string) {
  fireEvent.click(await screen.findByRole('button', { name: chip }));
  fireEvent.click(await screen.findByRole('button', { name: period }));
}

test('finds a time condition and changes its period without changing the SQL', async () => {
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await switchOn('created_at');

  expect(await screen.findByRole('button', { name: 'Created at: Since Jan 1, 2026' })).toBeTruthy();
  expect(api.findFilters).toHaveBeenLastCalledWith({ connectionId: 'c1', query: sql }, expect.anything());

  await choose('Created at: Since Jan 1, 2026', 'Last 30 days');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().query).toBe(sql);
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

test('filters stay on their conditions when the values are counted in the SQL, and when that’s undone', async () => {
  const plain = "SELECT total FROM orders WHERE created_at >= '2026-01-01'";
  const rows = Array.from({ length: 30 }, (_, i) => ({ values: [{ text: String(i) }] }));
  api.runQuery.mockResolvedValue({
    outcome: {
      case: 'result',
      value: { columns: [{ name: 'total', type: 'int4' }], rows, truncated: true, durationMs: 1n },
    },
  });
  // The server names a condition by its place, so it moves with the query.
  api.findFilters.mockImplementation(({ query }: { query: string }) =>
    Promise.resolve({
      targets: [query === plain ? main : target('main/from:q/where/created_at', 'subquery q')],
      unreadable: '',
    }),
  );
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(plain);
  await switchOn('created_at');
  await choose('Created at: Since Jan 1, 2026', 'Last 30 days');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));

  fireEvent.click(await screen.findByRole('radio', { name: 'Visualize' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Count in the SQL' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  const counted = lastRun().query;
  expect(counted).toContain('GROUP BY total');
  expect(lastRun().filters).toEqual([expect.objectContaining({ targets: ['main/from:q/where/created_at'] })]);

  // Undoing puts the old SQL back. The filter follows right away, even before the server has read the SQL.
  const searches = api.findFilters.mock.calls.length;
  fireEvent.change(screen.getByLabelText('SQL'), { target: { value: plain } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  expect(api.findFilters.mock.calls.length).toBe(searches);
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(3));
  expect(lastRun().query).toBe(plain);
  expect(lastRun().filters).toEqual([expect.objectContaining({ targets: ['main/where/created_at'] })]);
  // Once the server has read it, there's still only the one filter.
  await waitFor(() => expect(api.findFilters.mock.calls.length).toBeGreaterThan(searches));
  await waitFor(() => expect(screen.getAllByRole('button', { name: /^Created at: / })).toHaveLength(1));

  // And doing it again.
  fireEvent.change(screen.getByLabelText('SQL'), { target: { value: counted } });
  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(4));
  expect(lastRun().filters).toEqual([expect.objectContaining({ targets: ['main/from:q/where/created_at'] })]);
});

function ofKind(key: string, column: string, kind: FilterKind, written: object) {
  return {
    ...target(key, 'main query'),
    column,
    columnName: column,
    kind,
    written: undefined,
    writtenQuery: `${column} …`,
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
  await switchOn('status');

  fireEvent.click(await screen.findByRole('button', { name: 'Status: paid' }));
  await waitFor(() =>
    expect(api.listFilterValues).toHaveBeenCalledWith({ connectionId: 'c1', query: sql, target: 'main/where/status' }),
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
  expect(lastRun().query).toBe(sql);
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
  await switchOn('total');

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
  await switchOn('is_paid');

  await choose('Is paid: True', 'False');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));
  expect(lastRun().filters?.[0]?.value).toEqual({ case: 'boolean', value: expect.objectContaining({ value: false }) });

  await choose('Is paid: False', 'Any');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  expect(lastRun().filters?.[0]?.value).toEqual({ case: 'any', value: expect.anything() });
  expect(await screen.findByRole('button', { name: 'Is paid: Any' })).toBeTruthy();
});

test('a filter only changes conditions of its own kind', async () => {
  const sent = ofKind('main/where/sent', 'sent', FilterKind.TEXT, { writtenText: { values: ['yes'], negated: false } });
  api.findFilters.mockResolvedValue({ targets: [main, status, sent], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await switchOn('created_at');
  // No other date to change with it.
  expect(screen.queryByRole('combobox', { name: 'Also changes' })).toBeNull();

  await switchOn('status');
  fireEvent.click(screen.getByRole('combobox', { name: 'Also changes' }));
  expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['sent · main query']);
});

test('every condition is listed and starts off, and one filter can change several', async () => {
  api.findFilters.mockResolvedValue({ targets: [inCTE, main], unreadable: '' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  fireEvent.click(await screen.findByRole('tab', { name: 'Filters' }));
  await screen.findByRole('group', { name: 'created_at in the main query' });
  expect(cards()).toEqual(['created_at in the CTE r', 'created_at in the main query']);
  expect(screen.getAllByRole('switch').map((one) => (one as HTMLInputElement).checked)).toEqual([false, false]);
  expect(screen.queryByRole('group', { name: 'Chart filters' })).toBeNull();

  await switchOn('created_at');
  expect(within(screen.getByRole('group', { name: 'Chart filters' })).getAllByRole('button')).toHaveLength(1);
  // Showing it changes nothing about the results.
  expect(api.runQuery).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('combobox', { name: 'Also changes' }));
  fireEvent.click(await screen.findByRole('option', { name: 'created_at · CTE r' }));
  // The other is part of this filter now, so it has no card of its own.
  await waitFor(() => expect(cards()).toEqual(['created_at in the main query']));

  // Renaming applies to the chip.
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Order date' } });
  await choose('Order date: Since Jan 1, 2026', 'This month');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalled());
  expect(lastRun().filters?.[0]?.targets).toEqual(['main/where/created_at', 'main/cte:r/where/created_at']);
});

test('a filter switched off and on again is the same filter, in the same place', async () => {
  api.findFilters.mockResolvedValue({ targets: [main, status], unreadable: '' });
  const { store } = renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await switchOn('created_at');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Order date' } });
  await switchOn('status');
  const before = store.getState().query.filters.list;
  await choose('Order date: Since Jan 1, 2026', 'Last 7 days');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));

  // Its value goes with it, so the query runs as the SQL says.
  fireEvent.click(screen.getByRole('switch', { name: 'Filter by created_at in the main query' }));
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2));
  expect(lastRun().filters).toBeUndefined();
  expect(screen.queryByRole('button', { name: /^Order date: / })).toBeNull();
  expect(cards()).toEqual(['created_at in the main query', 'status in the main query']);

  fireEvent.click(screen.getByRole('switch', { name: 'Filter by created_at in the main query' }));
  expect(await screen.findByRole('button', { name: 'Order date: Since Jan 1, 2026' })).toBeTruthy();
  // The same id, so that a dashboard's filter linked to it stays linked.
  expect(store.getState().query.filters.list).toEqual(before);
  expect(api.runQuery).toHaveBeenCalledTimes(2);
});

test('a filter whose conditions leave the SQL says so, and won’t run without them', async () => {
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await switchOn('created_at');
  await choose('Created at: Since Jan 1, 2026', 'Last 7 days');
  await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1));

  api.findFilters.mockResolvedValue({ targets: [], unreadable: '' });
  await writeSql('SELECT count(*) AS n FROM orders');
  expect(await screen.findByText('Not found in the SQL. Put its conditions back, or switch it off.')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Run' }));
  expect(await screen.findByText(/The filter “Created at” isn’t in the SQL any more/)).toBeTruthy();
  expect(api.runQuery).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('switch', { name: 'Filter Created at' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Chart filters' })).toBeNull());
  expect(await screen.findByText(/Glint didn’t find any conditions to filter/)).toBeTruthy();
});

test('pointing at a condition highlights it in the SQL, until the tab changes', async () => {
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  fireEvent.click(await screen.findByRole('tab', { name: 'Filters' }));
  const card = await screen.findByRole('group', { name: 'created_at in the main query' });
  const highlighted = () => screen.getByLabelText('SQL').getAttribute('data-highlighted');
  expect(highlighted()).toBe('null');
  fireEvent.mouseEnter(card);
  expect(highlighted()).toBe('[{"from":0,"to":10}]');
  fireEvent.click(screen.getByRole('tab', { name: 'Chart' }));
  expect(highlighted()).toBe('null');
});

test('says why it can’t look for filters', async () => {
  api.findFilters.mockResolvedValue({ targets: [], unreadable: 'Glint couldn’t read this SQL: syntax error.' });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql('SELECT FROM WHERE');
  await waitFor(() => expect(api.findFilters).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('tab', { name: 'Filters' }));
  expect(await screen.findByText('Glint couldn’t read this SQL: syntax error.')).toBeTruthy();
});

test('says why a condition isn’t offered, and where it is', async () => {
  const reason = 'Glint doesn’t offer a filter on tags, because it’s an array.';
  api.findFilters.mockResolvedValue({
    targets: [],
    unreadable: '',
    skipped: [{ column: 'tags', place: '$match of stage 1', reason, range: { start: 3, end: 9 } }],
  });
  renderRoutes([{ path: '/query/:connectionId?', element: <QueryPage /> }], '/query/c1');
  await writeSql(sql);
  await waitFor(() => expect(api.findFilters).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('tab', { name: 'Filters' }));
  const list = await screen.findByRole('list', { name: 'Conditions that can’t be filters' });
  const why = within(list).getByRole('listitem');
  expect(why.textContent).toBe(`${reason} It’s in the $match of stage 1.`);
  fireEvent.mouseEnter(why);
  expect(screen.getByLabelText('SQL').dataset.highlighted).toBe(JSON.stringify([{ from: 3, to: 9 }]));
  fireEvent.mouseLeave(why);
  expect(screen.getByLabelText('SQL').dataset.highlighted).toBe('null');
});
