import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { ContextEvent, ContextInputSchema, ContextStatus, ContextType } from '../../gen/glint/v1/context_pb';
import { ConnectionKind, SyncState } from '../../gen/glint/v1/connection_pb';
import { FilterKind, RelativeKind, TimeUnit } from '../../gen/glint/v1/filter_pb';
import { SuggestionKind, SuggestionStatus } from '../../gen/glint/v1/suggestion_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { fetchCurrentUser } from '../session/sessionSlice';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { ContextEntryPage } from './ContextEntryPage';
import { ContextFormPage } from './ContextFormPage';
import { ContextPage } from './ContextPage';
import { changesFrom } from './entries';
import { SuggestionPage } from './SuggestionPage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  findFilters: vi.fn(),
  listContext: vi.fn(),
  getContext: vi.fn(),
  createContext: vi.fn(),
  updateContext: vi.fn(),
  archiveContext: vi.fn(),
  restoreContext: vi.fn(),
  deleteContext: vi.fn(),
  listContextVersions: vi.fn(),
  countSegment: vi.fn(),
  listFolders: vi.fn(),
  listCharts: vi.fn(),
  getChart: vi.fn(),
  getCurrentUser: vi.fn(),
  suggestContext: vi.fn(),
  listSuggestions: vi.fn(),
  saveContext: vi.fn(),
  forgetContext: vi.fn(),
  getSuggestion: vi.fn(),
  listAffectedCharts: vi.fn(),
  approveSuggestion: vi.fn(),
  declineSuggestion: vi.fn(),
  withdrawSuggestion: vi.fn(),
  getContextGuide: vi.fn(),
  listMissingContext: vi.fn(),
  dismissMissingWord: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  folderClient: api,
  chartClient: api,
  filterClient: api,
  contextClient: api,
  suggestionClient: api,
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
  queryConnectionIds: [],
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
      { path: '/context/suggestions/:suggestionId', element: <SuggestionPage /> },
      { path: '/context/suggestions/:suggestionId/edit', element: <ContextFormPage /> },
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
  api.listMissingContext.mockResolvedValue({ words: [], connections: [] });
  api.listContextVersions.mockResolvedValue({ versions: [] });
  api.listSuggestions.mockResolvedValue({ suggestions: [] });
  api.listAffectedCharts.mockResolvedValue({ charts: [], hidden: 0 });
  api.listContext.mockResolvedValue({
    archived: [],
    entries: [
      summary('e2', { type: ContextType.GLOSSARY, name: 'ARR', meaning: 'Annual recurring revenue.', everywhere: true }),
      summary('e1', {
        type: ContextType.SEGMENT,
        name: 'Customer',
        otherNames: ['client'],
        meaning: 'A company that pays us now.',
        connectionIds: ['c2', 'c1'],
        queryConnectionIds: ['c1', 'c2'],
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

test('someone who isn’t an admin suggests entries and changes, with why', async () => {
  api.countSegment.mockResolvedValue({ matching: 1n, total: 2n });
  api.getContext.mockResolvedValue(opened(customer, { moreHidden: true }));
  api.suggestContext.mockResolvedValue({ id: 's1' });
  api.getSuggestion.mockResolvedValue(suggested({ mine: true }));
  const { router } = await render('/context', Role.EDITOR);
  expect(await screen.findByRole('link', { name: 'Suggest an entry' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set up from your charts' })).toBeNull();
  await waitFor(() => router.navigate('/context/e1'));
  fireEvent.click(await screen.findByRole('link', { name: 'Suggest a change' }));

  expect(await screen.findByRole('heading', { name: 'Suggest a change to Customer' })).toBeTruthy();
  expect(screen.getByText(/That stays as it is/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'A company that pays.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Suggest it' }));
  expect(await screen.findByText('Say why, for the admins who decide.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Why'), { target: { value: 'Trials aren’t customers' } });
  fireEvent.click(screen.getByRole('button', { name: 'Suggest it' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/suggestions/s1'));
  expect(api.suggestContext.mock.calls[0]![0]).toMatchObject({
    id: 'e1',
    version: 3n,
    reason: 'Trials aren’t customers',
    input: { meaning: 'A company that pays.' },
  });
  expect(api.updateContext).not.toHaveBeenCalled();
  // They wait for an admin, and can take it back.
  expect(await screen.findByText('Waiting for an admin')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  api.withdrawSuggestion.mockResolvedValue({});
  fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context'));
  expect(api.withdrawSuggestion).toHaveBeenCalledWith({ id: 's1' });
});

test('a Viewer isn’t offered the types with SQL, and can suggest archiving an entry', async () => {
  api.listConnections.mockResolvedValue({ connections: [] });
  api.getContext.mockResolvedValue(opened(customer));
  api.suggestContext.mockResolvedValue({ id: 's1' });
  api.getSuggestion.mockResolvedValue(suggested({ mine: true }));
  const { router } = await render('/context/new', Role.VIEWER);
  expect(await screen.findByRole('radio', { name: 'Glossary' })).toBeTruthy();
  expect(screen.queryByRole('radio', { name: 'Metric' })).toBeNull();

  await waitFor(() => router.navigate('/context/e1'));
  fireEvent.click(await screen.findByRole('button', { name: 'Suggest archiving' }));
  fireEvent.change(await screen.findByLabelText('Why'), { target: { value: 'Nobody uses it' } });
  fireEvent.click(screen.getByRole('button', { name: 'Suggest archiving it' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/suggestions/s1'));
  expect(api.suggestContext).toHaveBeenCalledWith({ id: 'e1', version: 3n, remove: true, reason: 'Nobody uses it' });
  expect(api.deleteContext).not.toHaveBeenCalled();
});

const suggestion = {
  id: 's1',
  kind: SuggestionKind.CHANGE,
  status: SuggestionStatus.OPEN,
  entryId: 'e1',
  type: ContextType.SEGMENT,
  name: 'Customer',
  reason: 'Someone who canceled isn’t a customer either.',
  suggestedBy: 'Ben',
  app: 'Claude',
  suggestedAt: timestampFromMs(0),
  mine: false,
  answer: '',
  decidedBy: '',
};
/** A suggestion that changes only the condition for Production. */
const suggested = (more: object = {}, rest: object = {}) => ({
  suggestion: { ...suggestion, ...more },
  input: create(ContextInputSchema, {
    ...customer,
    segments: [{ ...customer.segments[0]!, condition: 'canceled_at IS NULL AND paid' }, customer.segments[1]!],
  }),
  entry: opened(customer).entries[0],
  changedSince: false,
  moreHidden: false,
  connections: names,
  ...rest,
});

test('a review shows what differs, the numbers before and after, and the charts that keep the old condition', async () => {
  api.getSuggestion.mockResolvedValue(suggested({}, { changedSince: true }));
  api.countSegment.mockImplementation(({ segment }: { segment: { condition: string } }) =>
    Promise.resolve({ matching: segment.condition.includes('paid') ? 640n : 812n, total: 1204n }),
  );
  api.listAffectedCharts.mockResolvedValue({
    charts: [
      { where: { case: 'chartId', value: 'k1' }, name: 'Customers by month', dashboard: '' },
      { where: { case: 'dashboardId', value: 'd1' }, name: 'Customers', dashboard: 'Sales' },
    ],
    hidden: 1,
  });
  api.approveSuggestion.mockResolvedValue({ entryId: 'e1' });
  api.getContext.mockResolvedValue(opened(customer));
  const { router } = await render('/context/suggestions/s1');
  expect(await screen.findByRole('heading', { name: 'Change Customer' })).toBeTruthy();
  expect(screen.getByText(/Suggested by Ben, through Claude/)).toBeTruthy();
  expect(screen.getByText(/changed after this was suggested/)).toBeTruthy();
  const production = within(screen.getByRole('group', { name: 'Condition in Production' }));
  expect(await within(production.getByRole('group', { name: 'Now' })).findByText('812 of 1,204 rows match')).toBeTruthy();
  expect(await within(production.getByRole('group', { name: 'Suggested' })).findByText('640 of 1,204 rows match')).toBeTruthy();
  // What stays the same isn't shown.
  expect(screen.queryByRole('group', { name: 'Condition in Warehouse' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Meaning' })).toBeNull();
  const charts = within(await screen.findByRole('group', { name: /Charts with/ }));
  expect(charts.getByRole('link', { name: 'Customers' }).getAttribute('href')).toBe('/dashboards/d1');
  expect(charts.getByText('1 more, in a folder that you can’t open')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1'));
  expect(api.approveSuggestion).toHaveBeenCalledWith({ id: 's1', version: 3n });
});

test('an admin can change a suggestion before approving it, or decline it with why', async () => {
  api.getSuggestion.mockResolvedValue(suggested());
  api.approveSuggestion.mockResolvedValue({ entryId: 'e1' });
  api.declineSuggestion.mockResolvedValue({});
  api.getContext.mockResolvedValue(opened(customer));
  api.countSegment.mockResolvedValue({ matching: 1n, total: 2n });
  const { router } = await render('/context/suggestions/s1');
  fireEvent.click(await screen.findByRole('link', { name: 'Edit and approve' }));
  expect(await screen.findByRole('heading', { name: 'Edit and approve Customer' })).toBeTruthy();
  expect(screen.getAllByLabelText<HTMLTextAreaElement>('Condition')[0]!.value).toBe('canceled_at IS NULL AND paid');
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'Edited' } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1'));
  expect(api.approveSuggestion.mock.calls[0]![0]).toMatchObject({ id: 's1', version: 3n, input: { meaning: 'Edited' } });

  await waitFor(() => router.navigate('/context/suggestions/s1'));
  fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Decline this suggestion?' }));
  fireEvent.change(dialog.getByLabelText('Why'), { target: { value: 'Not so' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Decline' }));
  await waitFor(() => expect(router.state.location.search).toBe('?show=suggestions'));
  expect(api.declineSuggestion).toHaveBeenCalledWith({ id: 's1', reason: 'Not so' });
});

test('admins see what waits for them, first of all if nothing is defined, and can copy the guide', async () => {
  api.listContext.mockResolvedValue({ archived: [], entries: [], connections: [] });
  api.listSuggestions.mockResolvedValue({ suggestions: [{ ...suggestion, kind: SuggestionKind.ADD, entryId: '' }] });
  api.getContextGuide.mockResolvedValue({ guide: 'Set up Glint’s context' });
  await render('/context');
  const list = within(await screen.findByRole('table', { name: 'To review' }));
  expect(list.getByRole('link', { name: /Add Customer.*canceled.*Segment · Ben, through Claude/ }).getAttribute('href')).toBe(
    '/context/suggestions/s1',
  );
  expect(screen.getByRole('radio', { name: 'To review 1' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Set up from your charts' }));
  expect(await screen.findByText('Set up Glint’s context')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy the guide' })).toBeTruthy();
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

test('a segment on MongoDB is a $match on a collection, and counts its documents', async () => {
  const orders = { ...connection('c3', 'Orders'), kind: ConnectionKind.MONGODB, mongodb: { address: 'db:27017', database: 'shop' } };
  api.listConnections.mockResolvedValue({ connections: [connection('c1', 'Production'), orders] });
  api.getSchema.mockResolvedValue({ tables: [{ schema: 'shop', name: 'orders' }] });
  const paying = create(ContextInputSchema, {
    type: ContextType.SEGMENT,
    name: 'Paying',
    meaning: 'An order that was paid.',
    connectionIds: ['c3'],
    segments: [{ connectionId: 'c3', table: 'shop.orders', condition: '{"status": "paid"}' }],
  });
  api.getContext.mockResolvedValue({ ...opened(paying), connections: [{ id: 'c3', name: 'Orders' }] });
  api.countSegment.mockResolvedValue({ matching: 3n, total: 5n });
  await render('/context/e1');
  expect(await screen.findByText('that match', { exact: false })).toBeTruthy();
  expect(screen.getByText('Documents of', { exact: false })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Count documents' }));
  expect(await screen.findByText('3 of 5 documents match')).toBeTruthy();

  // Its form asks for a collection, and what goes in $match.
  fireEvent.click(screen.getByRole('link', { name: 'Edit' }));
  const card = within(await screen.findByRole('group', { name: 'Condition' }));
  expect(card.getByRole('combobox', { name: 'Collection' })).toBeTruthy();
  expect(card.getByText('What goes in $match')).toBeTruthy();
  expect(card.getByRole('button', { name: 'Count documents' })).toBeTruthy();
});

test('a metric draws its chart', async () => {
  const metric = create(ContextInputSchema, {
    type: ContextType.METRIC,
    name: 'Sales',
    meaning: 'What we sold.',
    everywhere: true,
    charts: [{ connectionId: 'c1', query: 'SELECT region, total FROM sales', config: pie, addsUp: true }],
  });
  api.getContext.mockResolvedValue(opened(metric));
  await render('/context/e1');
  expect(await screen.findByRole('img', { name: /A pie chart of total by region/ })).toBeTruthy();
  expect(api.runQuery.mock.calls[0]![0]).toMatchObject({ connectionId: 'c1', query: 'SELECT region, total FROM sales' });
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
      attachments: [],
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
    charts: [{ connectionId: 'c1', query: 'SELECT region, total FROM sales', addsUp: true, filters: [] }],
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
  writtenQuery: "paid_on >= '2026-01-01'",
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
      query: 'SELECT 1',
      config: pie,
      filters: [{ id: 'f1', name: 'Paid on', kind: FilterKind.DATE, targets: [paidOn.target] }],
    },
    { connectionId: 'c2', query: 'SELECT 2', config: pie },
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
    chart: { name: 'Sales by region', description: 'What we sold.', connectionId: 'c1', query: 'SELECT 1', config: pie, filters: [] },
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
      charts: [{ connectionId: 'c1', query: 'SELECT 1', config: pie, addsUp: false }],
    },
  });
});

test('a chart without a database can’t become a metric', async () => {
  api.getChart.mockResolvedValue({ chart: { name: 'Old', description: '', connectionId: '', query: '', config: pie, filters: [] } });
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

test('archiving an entry asks first, and why', async () => {
  api.getContext.mockResolvedValue(opened(customer));
  api.archiveContext.mockResolvedValue({});
  const { router } = await render('/context/e1');
  fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
  fireEvent.change(await screen.findByLabelText('Why'), { target: { value: 'Nobody says it' } });
  expect(api.archiveContext).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Archive entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context'));
  expect(api.archiveContext).toHaveBeenCalledWith({ id: 'e1', reason: 'Nobody says it' });
});

const isArchived = { archivedAt: timestampFromMs(0), archivedBy: 'Grace' };

test('an archived entry can only be restored, or deleted for good', async () => {
  api.getContext.mockResolvedValue(opened(customer, isArchived));
  api.listContextVersions.mockResolvedValue({
    versions: [
      { version: 2n, entry: customer, reason: 'Nobody says it', savedBy: 'Grace', suggestedBy: 'Ben', app: '', approvedApp: 'Claude', event: ContextEvent.ARCHIVED },
      { version: 1n, entry: customer, reason: '', savedBy: 'Grace', suggestedBy: '', app: '', event: 0 },
    ],
  });
  api.restoreContext.mockRejectedValueOnce(new ConnectError('“Customer” is a name of another entry now.', Code.AlreadyExists));
  api.deleteContext.mockResolvedValue({});
  const { router } = await render('/context/e1');
  expect(await screen.findByText(/^Archived by Grace, through Claude ·/)).toBeTruthy();
  expect(screen.getByLabelText('History').textContent).toMatch(/Archived it“Nobody says it”Suggested by Ben · approved by Grace, through Claude ·.*Added it/);
  for (const name of ['Archive', 'Suggest archiving']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  expect(await screen.findByText(/is a name of another entry now/)).toBeTruthy();
  api.restoreContext.mockResolvedValue({});
  api.getContext.mockResolvedValue(opened(customer));
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
  expect(await screen.findByRole('button', { name: 'Archive' })).toBeTruthy();
  expect(api.restoreContext).toHaveBeenCalledWith({ id: 'e1' });

  api.getContext.mockResolvedValue(opened(customer, isArchived));
  await router.navigate('/context');
  await screen.findByRole('heading', { name: 'Context' });
  await router.navigate('/context/e1');
  fireEvent.click(await screen.findByRole('button', { name: 'Delete for good' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(api.deleteContext).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Delete for good' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context'));
  expect(api.deleteContext).toHaveBeenCalledWith({ id: 'e1' });
});

test('someone who can’t change an archived entry only sees that it is', async () => {
  api.getContext.mockResolvedValue(opened(customer, isArchived));
  await render('/context/e1', Role.EDITOR);
  expect(await screen.findByText(/^Archived by Grace/)).toBeTruthy();
  for (const name of ['Restore', 'Delete for good', 'Suggest archiving']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  expect(screen.queryByRole('link', { name: 'Suggest a change' })).toBeNull();
});

test('an archived entry can’t be edited from an old link', async () => {
  api.getContext.mockResolvedValue(opened(customer, isArchived));
  await render('/context/e1/edit');
  expect(await screen.findByText(/This entry is archived/)).toBeTruthy();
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

const churn = create(ContextInputSchema, { type: ContextType.GLOSSARY, name: 'Churn', meaning: 'A customer who left.', everywhere: true });
/** Ben's own, as Ben or an admin gets it. */
const own = (more: object = {}, input = churn) => ({
  entries: [{ id: 'p1', entry: input, needsAttention: [], version: 2n, status: ContextStatus.CONFIRMED, owner: 'Ben', mine: true, overruledBy: '', ...more }],
  connections: names,
});
const summaries = [summary('e2', { type: ContextType.GLOSSARY, name: 'ARR', meaning: 'Annual recurring revenue.', everywhere: true })];
const ownSummary = { ...summaries[0]!, id: 'p1', name: 'Churn', status: ContextStatus.INFERRED, owner: 'Ben', mine: true, overruledBy: '' };

test('Mine has the user’s own entries, apart from the organization’s, and adds more', async () => {
  api.listContext.mockResolvedValue({ archived: [], entries: [...summaries, ownSummary], connections: names });
  api.saveContext.mockResolvedValue({ entry: { id: 'p2' } });
  api.getContext.mockResolvedValue({ entries: [], connections: [] });
  const { router } = await render('/context', Role.EDITOR);
  await screen.findByRole('table', { name: 'Context' });
  expect(screen.queryByRole('link', { name: 'Churn' })).toBeNull();
  expect(screen.queryByRole('radio', { name: 'Everyone’s' })).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Mine 1' }));
  expect(await screen.findByRole('link', { name: 'Churn' })).toBeTruthy();
  expect(screen.getByText('Inferred')).toBeTruthy();
  expect(screen.getByText(/Admins can see them/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'ARR' })).toBeNull();

  fireEvent.click(screen.getByRole('link', { name: 'New entry' }));
  expect(await screen.findByRole('heading', { name: 'New entry of your own' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Lead' } });
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'Someone who asked for a price.' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Everywhere' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/p2'));
  expect(api.saveContext.mock.calls[0]![0]).toMatchObject({ confirmed: true, input: { name: 'Lead', everywhere: true } });
  expect(api.suggestContext).not.toHaveBeenCalled();
});

test('its owner confirms what an app worked out, and then suggests it for everyone', async () => {
  api.getContext.mockResolvedValueOnce(own({ status: ContextStatus.INFERRED })).mockResolvedValue(own());
  api.saveContext.mockResolvedValue({});
  api.suggestContext.mockResolvedValue({ id: 's1' });
  api.getSuggestion.mockResolvedValue(suggested({ mine: true }));
  const { router } = await render('/context/p1', Role.EDITOR);
  expect(await screen.findByText('Is this right?')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Suggest for everyone' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Suggest for everyone' }));
  expect(api.saveContext).toHaveBeenCalledWith({ id: 'p1', version: 2n, input: churn, confirmed: true });

  expect(await screen.findByRole('heading', { name: 'Suggest Churn for everyone' })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Why'), { target: { value: 'We all say it' } });
  fireEvent.click(screen.getByRole('button', { name: 'Suggest it' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/suggestions/s1'));
  expect(api.suggestContext.mock.calls[0]![0]).toMatchObject({ fromId: 'p1', reason: 'We all say it', input: { name: 'Churn' } });
});

test('archived entries are listed apart, one’s own under Mine', async () => {
  api.listContext.mockResolvedValue({
    entries: [ownSummary],
    archived: [
      { ...summary('a1', { ...customer, name: 'Client', status: ContextStatus.APPROVED }), ...isArchived },
      { ...ownSummary, id: 'a2', name: 'Whale', ...isArchived },
    ],
    connections: names,
  });
  await render('/context');
  // Even with nothing in use.
  fireEvent.click(await screen.findByRole('button', { name: 'See archived (1)' }));
  const link = within(screen.getByRole('table', { name: 'Archived' })).getByRole('link');
  expect(link.getAttribute('href')).toBe('/context/a1');
  expect(link.textContent).toMatch(/Client.*Archived by Grace/);
  fireEvent.click(screen.getByRole('radio', { name: 'Mine 1' }));
  fireEvent.click(await screen.findByRole('button', { name: 'See archived (1)' }));
  expect(within(screen.getByRole('table', { name: 'Archived' })).getByRole('link').textContent).toMatch(/Whale/);
});

test('its owner archives an entry, and sees when the organization’s is used instead', async () => {
  api.getContext.mockResolvedValue(own({ overruledBy: 'e1' }));
  api.archiveContext.mockResolvedValue({});
  const { router } = await render('/context/p1', Role.EDITOR);
  expect((await screen.findByRole('link', { name: 'See the organization’s' })).getAttribute('href')).toBe('/context/e1');
  expect(screen.queryByRole('link', { name: 'Suggest for everyone' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Archive entry' }));
  await waitFor(() => expect(router.state.location.search).toBe('?show=mine'));
  expect(api.archiveContext).toHaveBeenCalledWith({ id: 'p1', reason: '' });
});

const missingWords = {
  words: [
    { word: 'churn', connectionId: 'c2', people: 4, times: 14n, own: [{ ...ownSummary, mine: false }, { ...ownSummary, id: 'p2', owner: 'Cy', mine: false }] },
    { word: 'client', connectionId: '', people: 1, times: 2n, own: [] },
  ],
  connections: [{ id: 'c2', name: 'Warehouse' }],
};

test('admins see the words that nobody has defined, and define one', async () => {
  api.listContext.mockResolvedValue({ archived: [], entries: summaries, connections: names });
  api.listMissingContext.mockResolvedValue(missingWords);
  api.createContext.mockResolvedValue({ entry: { id: 'e9' } });
  api.getContext.mockResolvedValue({ entries: [], connections: [] });
  const { router } = await render('/context');
  fireEvent.click(await screen.findByRole('radio', { name: 'Missing 2' }));
  const [churn, client] = within(await screen.findByRole('table', { name: 'Missing' })).getAllByRole('row');
  expect(churn!.textContent).toContain('Warehouse · Looked up 14 times by 4 people');
  expect(within(churn!).getByRole('link', { name: 'Cy' }).getAttribute('href')).toBe('/context/p2');
  expect(client!.textContent).toContain('Looked up 2 times by 1 person');

  fireEvent.click(screen.getByRole('link', { name: 'Define churn' }));
  expect(((await screen.findByLabelText('Name')) as HTMLInputElement).value).toBe('churn');
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'A customer who left.' } });
  // Where it applies is still theirs to say, with the connection ready.
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  expect(await screen.findByText(/Choose where it applies/)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Only on some connections' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e9'));
  expect(api.createContext.mock.calls[0]![0]).toMatchObject({ input: { name: 'churn', everywhere: false, connectionIds: ['c2'] } });
});

test('a missing word becomes another name of an entry, or isn’t needed', async () => {
  api.listContext.mockResolvedValue({ archived: [], entries: [summary('e1', { ...customer, status: ContextStatus.APPROVED })], connections: names });
  api.listMissingContext.mockResolvedValueOnce(missingWords).mockResolvedValueOnce({ ...missingWords, words: missingWords.words.slice(0, 1) });
  api.getContext.mockResolvedValue(opened(customer));
  api.updateContext.mockResolvedValue({});
  api.dismissMissingWord.mockResolvedValue({});
  await render('/context?show=missing');
  fireEvent.click(await screen.findByRole('button', { name: 'client is the same as…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'What is “client” the same as?' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add the name' }));
  expect(await dialog.findByText('Choose what it’s the same as.')).toBeTruthy();
  fireEvent.click(dialog.getByRole('combobox', { name: 'Definition' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Customer (Segment)' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add the name' }));
  await waitFor(() => expect(screen.queryByText('client')).toBeNull());
  // The rest of the entry goes along, its SQL too.
  expect(api.updateContext.mock.calls[0]![0]).toMatchObject({
    id: 'e1',
    version: 3n,
    input: { name: 'Customer', otherNames: ['client', 'client'], segments: customer.segments },
  });

  api.listMissingContext.mockResolvedValue({ words: [], connections: [] });
  fireEvent.click(screen.getByRole('button', { name: 'churn is not needed' }));
  expect(await screen.findByText('Nothing is missing.')).toBeTruthy();
  expect(api.dismissMissingWord).toHaveBeenCalledWith({ word: 'churn' });
});

test('only admins see what’s missing', async () => {
  api.listContext.mockResolvedValue({ archived: [], entries: summaries, connections: names });
  await render('/context?show=missing', Role.EDITOR);
  await screen.findByRole('radio', { name: 'Organization' });
  expect(screen.queryByRole('radio', { name: /Missing/ })).toBeNull();
  expect(api.listMissingContext).not.toHaveBeenCalled();
});

test('admins see everyone’s, and can add one for all but not change it', async () => {
  api.listContext.mockImplementation(({ everyones }: { everyones?: boolean }) =>
    Promise.resolve({
      archived: [],
      entries: everyones ? [...summaries, { ...ownSummary, mine: false }, { ...ownSummary, id: 'p2', owner: 'Cy', mine: false }] : summaries,
      connections: names,
    }),
  );
  api.getContext.mockResolvedValue(own({ mine: false }));
  api.createContext.mockResolvedValue({ entry: { id: 'e9' } });
  const { router } = await render('/context');
  fireEvent.click(await screen.findByRole('radio', { name: 'Everyone’s' }));
  expect(await screen.findAllByRole('link', { name: 'Churn' })).toHaveLength(2);
  expect(screen.getByText('Cy')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('link', { name: 'Churn' })[0]!);
  expect(await screen.findByText(/Ben’s own/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'Add for everyone' }));
  expect(await screen.findByRole('heading', { name: 'Add Churn for everyone' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add for everyone' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e9'));
  expect(api.createContext.mock.calls[0]![0]).toMatchObject({ fromId: 'p1', input: { name: 'Churn' } });

  await waitFor(() => router.navigate('/context/p1/edit'));
  expect(await screen.findByText(/only they can change/)).toBeTruthy();
});

test('a decided suggestion says through which app', async () => {
  api.countSegment.mockResolvedValue({ matching: 640n, total: 1204n });
  const decided = { decidedBy: 'Grace', decidedAt: timestampFromMs(0), decidedApp: 'Claude' };
  api.getSuggestion.mockResolvedValue(suggested({ ...decided, status: SuggestionStatus.DECLINED, answer: 'We say churned.' }));
  await render('/context/suggestions/s1');
  expect((await screen.findByText('Declined')).closest('[role=alert]')?.textContent).toMatch(/We say churned\.Grace, through Claude ·/);
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
});
