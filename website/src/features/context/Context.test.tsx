import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { ContextInputSchema, ContextType } from '../../gen/glint/v1/context_pb';
import { SyncState } from '../../gen/glint/v1/connection_pb';
import { FilterKind, RelativeKind, TimeUnit } from '../../gen/glint/v1/filter_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { fetchCurrentUser } from '../session/sessionSlice';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { ContextEntryPage } from './ContextEntryPage';
import { ContextFormPage } from './ContextFormPage';
import { ContextPage } from './ContextPage';
import { changesFrom } from './entries';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  findFilters: vi.fn(),
  listContext: vi.fn(),
  getContext: vi.fn(),
  createContext: vi.fn(),
  updateContext: vi.fn(),
  deleteContext: vi.fn(),
  listContextVersions: vi.fn(),
  countSegment: vi.fn(),
  listFolders: vi.fn(),
  listCharts: vi.fn(),
  getChart: vi.fn(),
  getCurrentUser: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  folderClient: api,
  chartClient: api,
  filterClient: api,
  contextClient: api,
  sessionClient: api,
}));
vi.mock('../query/SqlEditor', () => ({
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
  timeZone: 'UTC',
  syncState: SyncState.SUCCEEDED,
  syncError: '',
  syncedAt: timestampFromMs(0),
});
const names = [
  { id: 'c1', name: 'Production' },
  { id: 'c2', name: 'Warehouse' },
];
const pie = '{"version": 1, "type": "pie", "slices": {"column": "region"}, "value": {"column": "total"}}';

const customer = create(ContextInputSchema, {
  type: ContextType.SEGMENT,
  name: 'Customer',
  otherNames: ['client'],
  meaning: 'A company that pays us now.',
  connectionIds: ['c1', 'c2'],
  segments: [
    { connectionId: 'c1', table: 'public.companies', condition: 'canceled_at IS NULL' },
    { connectionId: 'c2', table: 'dbt.companies', condition: "status = 'active'" },
  ],
});
const summary = (id: string, entry: object) => ({
  id,
  otherNames: [],
  meaning: '',
  everywhere: false,
  connectionIds: [],
  sqlConnectionIds: [],
  needsAttention: [],
  ...entry,
});
const opened = (entry: typeof customer, more: object = {}) => ({
  entries: [{ id: 'e1', entry, needsAttention: [], version: 3n, moreHidden: false, ...more }],
  connections: names,
});

async function render(path: string, role = Role.ADMIN) {
  api.getCurrentUser.mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'Ana', role } });
  const store = createStore();
  await store.dispatch(fetchCurrentUser());
  return renderRoutes(
    [
      { path: '/context', element: <ContextPage /> },
      { path: '/context/new', element: <ContextFormPage /> },
      { path: '/context/:entryId', element: <ContextEntryPage /> },
      { path: '/context/:entryId/edit', element: <ContextFormPage /> },
    ],
    path,
    store,
  );
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  for (const method of Object.values(api)) {
    method.mockReset();
  }
  api.listConnections.mockResolvedValue({ connections: [connection('c1', 'Production'), connection('c2', 'Warehouse')] });
  api.getSchema.mockResolvedValue({ tables: [{ schema: 'public', name: 'companies' }, { schema: 'public', name: 'orders' }] });
  api.findFilters.mockResolvedValue({ targets: [], unreadable: '' });
  api.listFolders.mockResolvedValue({ folders: [] });
  api.listContextVersions.mockResolvedValue({ versions: [] });
  api.listContext.mockResolvedValue({
    entries: [
      summary('e2', { type: ContextType.GLOSSARY, name: 'ARR', meaning: 'Annual recurring revenue.', everywhere: true }),
      summary('e1', {
        type: ContextType.SEGMENT,
        name: 'Customer',
        otherNames: ['client'],
        meaning: 'A company that pays us now.',
        connectionIds: ['c2', 'c1'],
        sqlConnectionIds: ['c1', 'c2'],
        needsAttention: ['Its table is gone.'],
      }),
      summary('e3', { type: ContextType.NOTE, name: 'Cents', meaning: 'Amounts are in cents.', connectionIds: ['c1'] }),
    ],
    connections: names,
  });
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
});

const listedNames = () =>
  within(screen.getByRole('table', { name: 'Context' }))
    .getAllByRole('link')
    .map((link) => link.textContent);

test('the list says what each entry is and where it applies, and narrows by words, type, and place', async () => {
  await render('/context');
  const row = (await screen.findByRole('link', { name: 'Customer' })).closest('tr')!;
  expect(within(row).getByText('Production, Warehouse')).toBeTruthy();
  expect(within(row).getByText('Also: client')).toBeTruthy();
  expect(within(row).getByText('Needs attention')).toBeTruthy();
  expect(within(screen.getByRole('link', { name: 'ARR' }).closest('tr')!).getByText('Everywhere')).toBeTruthy();

  const search = screen.getByRole('textbox', { name: 'Search context' });
  fireEvent.change(search, { target: { value: 'client' } });
  expect(listedNames()).toEqual(['Customer']);
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Notes' }));
  expect(listedNames()).toEqual(['Cents']);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Notes' }));

  // What applies on a connection includes what applies everywhere.
  fireEvent.click(screen.getByRole('combobox', { name: 'Applies' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Warehouse', hidden: true }));
  expect(listedNames()).toEqual(['ARR', 'Customer']);
});

test('only admins can add and change entries', async () => {
  api.getContext.mockResolvedValue(opened(customer));
  const { router } = await render('/context', Role.EDITOR);
  await screen.findByRole('link', { name: 'Customer' });
  expect(screen.queryByRole('link', { name: 'New entry' })).toBeNull();
  await waitFor(() => router.navigate('/context/e1/edit'));
  expect(await screen.findByRole('heading', { name: 'Customer' })).toBeTruthy();
  expect(router.state.location.pathname).toBe('/context/e1');
  expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
});

test('an entry shows its SQL one connection at a time, and counts its rows when asked', async () => {
  api.getContext.mockResolvedValue(opened(customer, { moreHidden: true }));
  api.countSegment.mockResolvedValue({ matching: 812n, total: 1204n });
  await render('/context/e1');
  expect((await screen.findByLabelText('Condition')).textContent).toBe('canceled_at IS NULL');
  expect(screen.getByText(/databases that you can’t query/)).toBeTruthy();
  expect(api.countSegment).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'Warehouse' }));
  expect(screen.getByLabelText('Condition').textContent).toBe("status = 'active'");
  fireEvent.click(screen.getByRole('button', { name: 'Count rows' }));
  expect(await screen.findByText('812 of 1,204 rows match')).toBeTruthy();
  expect(api.countSegment.mock.calls[0]![0]).toMatchObject({ segment: { connectionId: 'c2', table: 'dbt.companies' } });
  // The count was the other condition's.
  fireEvent.click(screen.getByRole('radio', { name: 'Production' }));
  expect(screen.queryByText('812 of 1,204 rows match')).toBeNull();
});

test('a metric draws its chart', async () => {
  const metric = create(ContextInputSchema, {
    type: ContextType.METRIC,
    name: 'Sales',
    meaning: 'What we sold.',
    everywhere: true,
    charts: [{ connectionId: 'c1', sql: 'SELECT region, total FROM sales', config: pie, addsUp: true }],
  });
  api.getContext.mockResolvedValue(opened(metric));
  await render('/context/e1');
  expect(await screen.findByRole('img', { name: /A pie chart of total by region/ })).toBeTruthy();
  expect(api.runQuery.mock.calls[0]![0]).toMatchObject({ connectionId: 'c1', sql: 'SELECT region, total FROM sales' });
  expect(screen.getByText('Its periods add up into longer ones.')).toBeTruthy();
});

test('a new entry must say where it applies, and an SQL condition’s connection is added to that', async () => {
  api.createContext.mockResolvedValue({ entry: { id: 'e1' } });
  api.getContext.mockResolvedValue(opened(customer));
  const { router } = await render('/context/new');
  fireEvent.click(await screen.findByRole('radio', { name: 'Segment' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Customer ' } });
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'A company that pays us now.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  expect(await screen.findByText(/Choose where it applies/)).toBeTruthy();
  expect(api.createContext).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('radio', { name: 'Only on some connections' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add a condition' }));
  const card = within(screen.getByRole('group', { name: 'Condition' }));
  fireEvent.click(card.getByRole('combobox', { name: 'Table' }));
  fireEvent.click(await screen.findByRole('option', { name: 'public.companies', hidden: true }));
  fireEvent.change(card.getByLabelText('Condition'), { target: { value: 'canceled_at IS NULL' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1'));
  expect(api.createContext.mock.calls[0]![0]).toEqual({
    input: {
      type: ContextType.SEGMENT,
      name: 'Customer',
      otherNames: [],
      meaning: 'A company that pays us now.',
      everywhere: false,
      connectionIds: ['c1'],
      segments: [{ connectionId: 'c1', table: 'public.companies', condition: 'canceled_at IS NULL' }],
      charts: [],
      tables: [],
    },
  });
});

test('a metric’s chart is made in the chart editor, which goes back to the form with it', async () => {
  api.createContext.mockResolvedValue({ entry: { id: 'e1' } });
  api.getContext.mockResolvedValue(opened(customer));
  const { store } = await render('/context/new');
  fireEvent.click(await screen.findByRole('radio', { name: 'Metric' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sales' } });
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'What we sold.' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Everywhere' }));
  fireEvent.click(screen.getByRole('button', { name: 'Make a new chart' }));

  expect(await screen.findByText('Chart for Sales')).toBeTruthy();
  const use = screen.getByRole('button', { name: 'Use this chart' });
  expect(use.getAttribute('aria-disabled')).toBe('true');
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT region, total FROM sales' } });
  fireEvent.click(screen.getByRole('button', { name: /^Run/ }));
  await waitFor(() => expect(use.getAttribute('aria-disabled')).toBe('false'));
  fireEvent.click(use);

  // The form has what was typed before, and the editor is empty for the Query page.
  expect((await screen.findByLabelText<HTMLInputElement>('Name')).value).toBe('Sales');
  expect(store.getState().query).toMatchObject({ sql: '', forMetric: false });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Its periods add up' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(api.createContext).toHaveBeenCalled());
  const { input } = api.createContext.mock.calls[0]![0] as { input: { charts: { config: string }[] } };
  expect(input).toMatchObject({
    everywhere: true,
    connectionIds: [],
    charts: [{ connectionId: 'c1', sql: 'SELECT region, total FROM sales', addsUp: true, filters: [] }],
  });
  expect(JSON.parse(input.charts[0]!.config)).toMatchObject({ version: 1 });
});

/** What the server finds in SQL with "WHERE paid_on >= '2026-01-01'". */
const paidOn = {
  target: 'main/where/paid_on',
  place: 'main query',
  column: 'paid_on',
  columnName: 'paid_on',
  kind: FilterKind.DATE,
  written: { range: { case: 'relative', value: { kind: RelativeKind.THIS, count: 0, unit: TimeUnit.YEAR } } },
  writtenSql: "paid_on >= '2026-01-01'",
  ranges: [],
};
const sales = create(ContextInputSchema, {
  type: ContextType.METRIC,
  name: 'Sales',
  meaning: 'Paid orders.',
  everywhere: true,
  charts: [
    {
      connectionId: 'c1',
      sql: 'SELECT 1',
      config: pie,
      filters: [{ id: 'f1', name: 'Paid on', kind: FilterKind.DATE, targets: [paidOn.target] }],
    },
    { connectionId: 'c2', sql: 'SELECT 2', config: pie },
  ],
});
const lastRun = () =>
  api.runQuery.mock.lastCall![0] as { connectionId: string; filters: { targets: string[]; value: { value: unknown } }[] };

test('a metric’s page has its filters, from the link that an AI app gave and in the address', async () => {
  api.getContext.mockResolvedValue(opened(sales));
  api.findFilters.mockResolvedValue({ targets: [paidOn], unreadable: '' });
  window.history.replaceState(null, '', '/context/e1?connection=c1&f.f1=previous-month&f.other=all');
  await render('/context/e1');
  expect(await screen.findByRole('button', { name: 'Paid on: Previous month' })).toBeTruthy();
  await waitFor(() => expect(api.runQuery).toHaveBeenCalled());
  expect(lastRun()).toMatchObject({
    connectionId: 'c1',
    filters: [{ targets: [paidOn.target], name: 'Paid on', value: { case: 'time' } }],
  });

  // Without a value of its own, it says what the SQL has.
  fireEvent.click(screen.getByRole('button', { name: 'Use the chart’s own period for Paid on' }));
  expect(await screen.findByRole('button', { name: 'Paid on: This year' })).toBeTruthy();
  await waitFor(() => expect(lastRun().filters).toEqual([]));
  expect(window.location.search).toBe('?connection=c1');

  // Another connection has its own chart, without this filter.
  fireEvent.click(screen.getByRole('radio', { name: 'Warehouse' }));
  await waitFor(() => expect(lastRun().connectionId).toBe('c2'));
  expect(window.location.search).toBe('?connection=c2');
  expect(screen.queryByRole('group', { name: 'Chart filters' })).toBeNull();
});

test('a saved chart becomes a metric with a copy of it, once someone says where it applies', async () => {
  api.getChart.mockResolvedValue({
    chart: { name: 'Sales by region', description: 'What we sold.', connectionId: 'c1', sql: 'SELECT 1', config: pie, filters: [] },
  });
  api.createContext.mockResolvedValue({ entry: { id: 'e1' } });
  api.getContext.mockResolvedValue(opened(sales));
  const { router } = await render('/context/new?chart=s1');
  expect((await screen.findByLabelText<HTMLInputElement>('Name')).value).toBe('Sales by region');
  expect(api.getChart.mock.lastCall![0]).toEqual({ id: 's1' });
  expect(screen.getByText(/It has no date filter/)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Only on some connections' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1'));
  expect(api.createContext.mock.calls[0]![0]).toMatchObject({
    input: {
      type: ContextType.METRIC,
      name: 'Sales by region',
      meaning: 'What we sold.',
      connectionIds: ['c1'],
      charts: [{ connectionId: 'c1', sql: 'SELECT 1', config: pie, addsUp: false }],
    },
  });
});

test('a chart without a database can’t become a metric', async () => {
  api.getChart.mockResolvedValue({ chart: { name: 'Old', description: '', connectionId: '', sql: '', config: pie, filters: [] } });
  await render('/context/new?chart=s1');
  expect(await screen.findByText(/database was deleted/)).toBeTruthy();
});

test('changing an entry sends the version it was changed from, and says why it couldn’t be saved', async () => {
  api.getContext.mockResolvedValue(opened(customer));
  api.updateContext.mockRejectedValue(new ConnectError('Someone else changed this entry.', Code.Aborted));
  const { router } = await render('/context/e1/edit');
  fireEvent.change(await screen.findByLabelText('Meaning'), { target: { value: 'A company that pays.' } });
  fireEvent.change(screen.getByLabelText('Why it’s changing'), { target: { value: 'Simpler' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/Someone else changed this entry/)).toBeTruthy();
  expect(api.updateContext.mock.calls[0]![0]).toMatchObject({
    id: 'e1',
    version: 3n,
    reason: 'Simpler',
    input: { meaning: 'A company that pays.', connectionIds: ['c1', 'c2'] },
  });
  // Leaving asks first, since it isn't saved.
  void router.navigate('/context');
  expect(await screen.findByText('Leave without saving?')).toBeTruthy();
});

test('deleting an entry asks first', async () => {
  api.getContext.mockResolvedValue(opened(customer));
  api.deleteContext.mockResolvedValue({});
  const { router } = await render('/context/e1');
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  expect(api.deleteContext).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Delete entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context'));
  expect(api.deleteContext).toHaveBeenCalledWith({ id: 'e1' });
});

test('the history says what each version changed', () => {
  const change = (part: Partial<typeof customer>) => changesFrom(customer, { ...customer, ...part });
  expect(changesFrom(undefined, customer)).toBe('Added it');
  expect(change({ meaning: 'Other' })).toBe('Changed the meaning');
  expect(change({ meaning: 'Other', name: 'Client', everywhere: true })).toBe(
    'Changed the name, the meaning and where it applies',
  );
  expect(change({ segments: customer.segments.slice(0, 1) })).toBe('Changed the conditions');
  expect(change({})).toBe('Saved it without a change you can see');
});
