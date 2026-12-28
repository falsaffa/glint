import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SyncState } from '../../gen/glint/v1/connection_pb';
import {
  AttachedChartSchema,
  AttachedDashboardSchema,
  AttachedDocumentSchema,
  AttachmentKind,
  ContextAttachmentSchema,
  ContextInputSchema,
  ContextStatus,
  ContextType,
} from '../../gen/glint/v1/context_pb';
import { LinkKind, LinkState } from '../../gen/glint/v1/document_content_pb';
import { DocumentSchema } from '../../gen/glint/v1/document_pb';
import { FilterKind, FilterTargetSchema } from '../../gen/glint/v1/filter_pb';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { SuggestionKind, SuggestionStatus } from '../../gen/glint/v1/suggestion_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { filterSwitchedOff } from '../query/querySlice';
import { fetchCurrentUser } from '../session/sessionSlice';
import { AttachedPage } from './AttachedPage';
import { ContextEntryPage } from './ContextEntryPage';
import { ContextFormPage } from './ContextFormPage';
import { changesFrom } from './entries';
import { SuggestionPage } from './SuggestionPage';

const api = vi.hoisted(() => ({
  listConnections: vi.fn(),
  getSchema: vi.fn(),
  runQuery: vi.fn(),
  findFilters: vi.fn(),
  listFilterValues: vi.fn(),
  getContext: vi.fn(),
  getContextAttachment: vi.fn(),
  createContext: vi.fn(),
  updateContext: vi.fn(),
  listContextVersions: vi.fn(),
  listFolders: vi.fn(),
  listShared: vi.fn(),
  listCharts: vi.fn(),
  getChart: vi.fn(),
  getDashboard: vi.fn(),
  getDocument: vi.fn(),
  getCurrentUser: vi.fn(),
  listSuggestions: vi.fn(),
  getSuggestion: vi.fn(),
  listAffectedCharts: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  connectionClient: api,
  schemaClient: api,
  queryClient: api,
  folderClient: api,
  chartClient: api,
  dashboardClient: api,
  documentClient: api,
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

const pie = '{"version":1,"type":"pie","slices":{"column":"region"},"value":{"column":"total"}}';
const names = [
  { id: 'c1', name: 'Production' },
  { id: 'c2', name: 'Warehouse' },
];
const place = (row: number) => ({ column: 0, row, width: 16, height: 8 });
const region = { id: 'f1', name: 'Region', kind: FilterKind.TEXT, targets: ['main/where/region'] };
/** An entry's copy of a dashboard: one chart with a filter, another on a database that the user can't query, and text. */
const board = create(AttachedDashboardSchema, {
  charts: [
    { id: 'b1', title: 'Sales', connectionId: 'c1', query: 'SELECT sales', config: pie, place: place(0), filters: [region], canQuery: true },
    { id: 'b2', title: 'Orders', connectionId: 'c1', query: 'SELECT orders', config: pie, place: place(8), canQuery: true },
    { id: 'b3', title: 'Costs', connectionId: 'c2', place: place(16) },
  ],
  filters: [
    {
      id: 'd1',
      name: 'Where',
      kind: FilterKind.TEXT,
      links: [{ chartId: 'b1', filterId: 'f1' }],
      startsAs: { value: { case: 'text', value: { values: ['North'] } } },
    },
  ],
});
const overview = create(ContextAttachmentSchema, {
  id: 'a1',
  name: 'Overview',
  description: 'How we lay them out',
  outline: { kind: AttachmentKind.DASHBOARD, charts: ['Sales', 'Orders', 'Costs'], connectionIds: ['c1', 'c2'], fingerprint: 'x' },
});
const example = create(ContextAttachmentSchema, {
  id: 'a2',
  name: 'By region',
  outline: { kind: AttachmentKind.CHART, connectionIds: ['c1'], fingerprint: 'y' },
});
const colors = create(ContextInputSchema, {
  type: ContextType.PREFERENCE,
  name: 'Colors',
  meaning: 'Like these.',
  everywhere: true,
  attachments: [overview, example],
});
const opened = (entry = colors) => ({
  entries: [{ id: 'e1', entry, needsAttention: [], version: 3n, moreHidden: false, status: ContextStatus.APPROVED }],
  connections: names,
});
type Sent = { input: { attachments: { id: string; name: string; description: string; content?: { case: string; value: Record<string, unknown> } }[] } };

async function render(path: string, role = Role.ADMIN) {
  api.getCurrentUser.mockResolvedValue({ user: { id: 'u1', email: 'a@b.co', name: 'Ana', role } });
  const store = createStore();
  await store.dispatch(fetchCurrentUser());
  return renderRoutes(
    [
      { path: '/context/new', element: <ContextFormPage /> },
      { path: '/context/suggestions/:suggestionId', element: <SuggestionPage /> },
      { path: '/context/suggestions/:suggestionId/attached/:attachmentId', element: <AttachedPage /> },
      { path: '/context/:entryId', element: <ContextEntryPage /> },
      { path: '/context/:entryId/edit', element: <ContextFormPage /> },
      { path: '/context/:entryId/attached/:attachmentId', element: <AttachedPage /> },
    ],
    path,
    store,
  );
}

/** Stands in for the browser's IntersectionObserver, with everything near the screen. */
class EverythingNear {
  constructor(private callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    queueMicrotask(() =>
      act(() => this.callback([{ target, isIntersecting: true }] as unknown as IntersectionObserverEntry[], this as unknown as IntersectionObserver)),
    );
  }
  disconnect() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', EverythingNear);
  window.history.replaceState(null, '', '/');
  for (const method of Object.values(api)) {
    method.mockReset();
  }
  api.listConnections.mockResolvedValue({
    connections: [
      { id: 'c1', name: 'Production', host: 'db', port: 5432, database: 'shop', username: 'reader', sslMode: 2, timeZone: 'UTC', syncState: SyncState.SUCCEEDED, syncError: '', syncedAt: timestampFromMs(0) },
    ],
  });
  api.getSchema.mockResolvedValue({ tables: [] });
  api.findFilters.mockResolvedValue({ targets: [], unreadable: '' });
  api.listFilterValues.mockResolvedValue({ values: ['North', 'South'], more: false });
  api.listContextVersions.mockResolvedValue({ versions: [] });
  api.listSuggestions.mockResolvedValue({ suggestions: [] });
  api.listAffectedCharts.mockResolvedValue({ charts: [], hidden: 0 });
  api.listShared.mockResolvedValue({ items: [] });
  api.listFolders.mockResolvedValue({
    folders: [{ id: 'm', name: 'My Folder', parentId: '', private: true, myFolder: true, access: FolderAccess.ADMIN }],
  });
  api.listCharts.mockResolvedValue({
    charts: [{ id: 'k1', folderId: 'm', name: 'Refunds', description: '', type: 'pie' }],
    dashboards: [{ id: 'k2', folderId: 'm', name: 'Shop', description: '', chartCount: 1, textCount: 0 }],
    documents: [{ id: 'k3', folderId: 'm', name: 'Guide', description: '', chartCount: 1, imageCount: 0 }],
  });
  api.getContext.mockResolvedValue(opened());
  api.getContextAttachment.mockImplementation(({ id }: { id: string }) =>
    Promise.resolve({
      attachment:
        id === 'a1'
          ? { ...overview, content: { case: 'dashboard', value: board } }
          : { ...example, content: { case: 'chart', value: create(AttachedChartSchema, { connectionId: 'c1', query: 'SELECT region', config: pie, canQuery: true }) } },
      connections: names,
    }),
  );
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

const chart = { id: 'k1', name: 'Refunds', description: 'Money back', connectionId: 'c1', query: 'SELECT refunds', config: pie, filters: [region], canQuery: true };
const pick = async (what: 'chart' | 'dashboard' | 'document', name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `Attach a ${what}` }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.click(await dialog.findByRole('button', { name: new RegExp(name) }));
  return dialog;
};

test('charts and dashboards are attached as copies, to any type of entry', async () => {
  api.getChart.mockResolvedValue({ chart });
  api.getDashboard.mockResolvedValue({ dashboard: { id: 'k2', name: 'Shop', description: '', charts: board.charts.slice(0, 1), texts: [], filters: [] } });
  api.createContext.mockResolvedValue({ entry: { id: 'e1' } });
  const { router } = await render('/context/new');
  for (const type of ['Glossary', 'Segment', 'Metric', 'Note', 'Preference']) {
    fireEvent.click(await screen.findByRole('radio', { name: type }));
    expect(screen.getByRole('button', { name: 'Attach a chart' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Attach a dashboard' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Attach a document' })).toBeTruthy();
  }
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Colors' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Preference' }), { target: { value: 'Like these.' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Everywhere' }));
  await pick('chart', 'Refunds');
  const refunds = within(await screen.findByRole('group', { name: 'Refunds' }));
  expect(refunds.getByLabelText<HTMLTextAreaElement>('What to notice').value).toBe('Money back');
  fireEvent.change(refunds.getByLabelText('What to notice'), { target: { value: 'The colors' } });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await pick('dashboard', 'Shop');
  expect(await screen.findByText('Dashboard with Sales')).toBeTruthy();

  const shop = within(screen.getByRole('group', { name: 'Shop' }));
  fireEvent.change(shop.getByLabelText('Dashboard name'), { target: { value: ' ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  expect(await screen.findByText('Name each chart, dashboard, and document that’s attached.')).toBeTruthy();
  fireEvent.change(within(screen.getByRole('group', { name: 'Untitled dashboard' })).getByLabelText('Dashboard name'), { target: { value: 'Our shop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1'));
  const [first, second] = (api.createContext.mock.calls[0]![0] as Sent).input.attachments;
  expect(first).toMatchObject({
    id: '',
    name: 'Refunds',
    description: 'The colors',
    content: { case: 'chart', value: { connectionId: 'c1', query: 'SELECT refunds', config: pie, filters: [region] } },
  });
  expect(second).toMatchObject({ id: '', name: 'Our shop', content: { case: 'dashboard', value: { charts: [{ title: 'Sales', query: 'SELECT sales' }] } } });
});

test('what someone can’t query can’t be attached', async () => {
  api.getChart.mockResolvedValue({ chart: { ...chart, canQuery: false } });
  api.getDashboard.mockResolvedValue({ dashboard: { id: 'k2', name: 'Shop', description: '', charts: board.charts, texts: [], filters: [] } });
  await render('/context/new');
  const dialog = await pick('chart', 'Refunds');
  expect(await dialog.findByText(/can’t query the database of “Refunds”/)).toBeTruthy();
  fireEvent.click(dialog.getAllByRole('button')[0]!);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await (await pick('dashboard', 'Shop')).findByText(/can’t query the database of “Costs”/)).toBeTruthy();
  expect(screen.queryByRole('group', { name: 'Shop' })).toBeNull();
});

test('someone who can query nothing keeps what’s attached, and can remove it, but adds none', async () => {
  api.listConnections.mockResolvedValue({ connections: [] });
  await render('/context/e1/edit', Role.VIEWER);
  expect(await screen.findByRole('group', { name: 'Overview' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove Overview' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit dashboard Overview' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Attach a chart' })).toBeNull();
});

test('a copy is changed inside its entry, and the rest is sent as unchanged', async () => {
  api.updateContext.mockResolvedValue({ entry: { id: 'e1' } });
  const { router, store } = await render('/context/e1/edit');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit dashboard Overview' }));
  expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy();
  expect(api.getContextAttachment).toHaveBeenCalledWith({ contextId: 'e1', id: 'a1' });
  // A chart on a database that the user can't query says so, and keeps its place.
  const costs = within(screen.getByRole('region', { name: 'Costs' }));
  expect(costs.getByText('You can’t query this chart’s database.')).toBeTruthy();
  expect(costs.queryByRole('button', { name: 'Edit Costs' })).toBeNull();
  expect(costs.getByRole('button', { name: 'Duplicate Costs' }).getAttribute('aria-disabled')).toBe('true');

  fireEvent.click(screen.getByRole('button', { name: 'Remove Orders' }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Sales' }));
  expect((await screen.findByLabelText<HTMLInputElement>('Chart name')).value).toBe('Sales');
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Net sales' } });
  const use = screen.getByRole('button', { name: 'Use this chart' });
  await waitFor(() => expect(use.getAttribute('aria-disabled')).toBe('false'));
  fireEvent.click(use);
  expect(await screen.findByRole('region', { name: 'Net sales' })).toBeTruthy();
  // The dashboard that's open elsewhere isn't touched.
  expect(store.getState().dashboard).toMatchObject({ id: null, draft: null });
  fireEvent.click(screen.getByRole('button', { name: 'Use this dashboard' }));
  expect(await screen.findByText('Dashboard with Net sales, Costs')).toBeTruthy();
  expect(api.updateContext).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1'));
  const { attachments } = (api.updateContext.mock.calls[0]![0] as Sent).input;
  expect(attachments).toEqual([
    { id: 'a1', name: 'Overview', description: 'How we lay them out', content: expect.anything() as object },
    { id: 'a2', name: 'By region', description: '' },
  ]);
  expect(attachments[0]!.content).toMatchObject({
    case: 'dashboard',
    value: { charts: [{ id: 'b1', title: 'Net sales', connectionId: 'c1' }, { id: 'b3', title: 'Costs', connectionId: 'c2', query: '' }], filters: [{ name: 'Where' }] },
  });
});

test('a dashboard’s results that arrive late leave the chart being edited as it is', async () => {
  const result = (await api.runQuery()) as unknown;
  const arrive: (() => void)[] = [];
  api.runQuery.mockImplementation(() => new Promise((resolve) => arrive.push(() => resolve(result))));
  await render('/context/e1/edit');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit dashboard Overview' }));
  await screen.findByRole('heading', { name: 'Overview' });
  await waitFor(() => expect(arrive).toHaveLength(2));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Orders' }));
  fireEvent.change(await screen.findByLabelText('Chart name'), { target: { value: 'Net orders' } });
  await waitFor(() => expect(arrive.length).toBeGreaterThan(2));
  // The dashboard's own, which it started before its chart was opened.
  await act(async () => arrive.slice(0, 2).forEach((give) => give()));
  expect(screen.getByLabelText<HTMLInputElement>('Chart name').value).toBe('Net orders');
  await act(async () => arrive.slice(2).forEach((give) => give()));
  expect(await screen.findByRole('img')).toBeTruthy();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Use this chart' }).getAttribute('aria-disabled')).toBe('false'));
});

test('leaving a copy with changes asks first, and an attached chart opens in the chart editor', async () => {
  api.updateContext.mockResolvedValue({ entry: { id: 'e1' } });
  await render('/context/e1/edit');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit dashboard Overview' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Orders' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
  expect(await screen.findByText('Dashboard with Sales, Orders, Costs')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Edit chart By region' }));
  fireEvent.change(await screen.findByLabelText('SQL'), { target: { value: 'SELECT other' } });
  fireEvent.click(screen.getByRole('button', { name: /^Run/ }));
  const use = screen.getByRole('button', { name: 'Use this chart' });
  await waitFor(() => expect(use.getAttribute('aria-disabled')).toBe('false'));
  fireEvent.click(use);
  fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api.updateContext).toHaveBeenCalled());
  const { attachments } = (api.updateContext.mock.calls[0]![0] as Sent).input;
  expect(attachments[0]).not.toHaveProperty('content');
  expect(attachments[1]!.content).toMatchObject({ case: 'chart', value: { query: 'SELECT other' } });
});

test('an entry lists what’s attached, without running any of it, and each opens on its own', async () => {
  const { router } = await render('/context/e1');
  const attached = within(await screen.findByRole('group', { name: 'Attached' }));
  expect(attached.getByText('Dashboard with Sales, Orders, Costs')).toBeTruthy();
  expect(attached.getByText('How we lay them out')).toBeTruthy();
  expect(api.runQuery).not.toHaveBeenCalled();
  fireEvent.click(attached.getByRole('link', { name: /By region/ }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/context/e1/attached/a2'));
  expect(await screen.findByRole('img')).toBeTruthy();
  expect(screen.getByLabelText('SQL').textContent).toBe('SELECT region');
  expect(screen.getByRole('link', { name: 'Back to the entry' }).getAttribute('href')).toBe('/context/e1');
});

test('an attached dashboard runs its charts, and a filter runs only those it’s linked to again', async () => {
  await render('/context/e1/attached/a1');
  expect(await screen.findAllByRole('img')).toHaveLength(2);
  expect(screen.getByText('You can’t query this chart’s database.')).toBeTruthy();
  const runs = () => api.runQuery.mock.calls.map(([request]) => request as { query: string; filters: { targets: string[]; value: { value: unknown } }[] });
  expect(runs().map(({ query }) => query).sort()).toEqual(['SELECT orders', 'SELECT sales']);
  // It opens with the value it starts as.
  expect(runs().find(({ query }) => query === 'SELECT sales')!.filters).toMatchObject([{ targets: ['main/where/region'], value: { value: { values: ['North'] } } }]);

  fireEvent.click(screen.getByRole('button', { name: /^Where: / }));
  await waitFor(() => expect(api.listFilterValues).toHaveBeenCalledWith({ connectionId: 'c1', query: 'SELECT sales', target: 'main/where/region' }));
  const values = screen.getByRole('combobox', { name: 'Values' });
  fireEvent.focus(values);
  fireEvent.click(values);
  fireEvent.change(values, { target: { value: 'South' } });
  fireEvent.keyDown(values, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(runs()).toHaveLength(3));
  expect(runs()[2]).toMatchObject({ query: 'SELECT sales', filters: [{ value: { value: { values: ['North', 'South'] } } }] });
  // A link shows the same.
  expect(window.location.search).toContain('f.d1=');
});

test('someone who can’t query an attached chart’s database sees its name, and not its SQL', async () => {
  api.getContextAttachment.mockResolvedValue({
    attachment: { ...example, content: { case: 'chart', value: create(AttachedChartSchema, { connectionId: 'c1' }) } },
    connections: names,
  });
  await render('/context/e1/attached/a2', Role.VIEWER);
  expect(await screen.findByRole('heading', { name: 'By region' })).toBeTruthy();
  expect(screen.getByText('You can’t query this chart’s database.')).toBeTruthy();
  expect(screen.queryByLabelText('SQL')).toBeNull();
  expect(api.runQuery).not.toHaveBeenCalled();
});

test('a review says what would be attached, changed, and removed, and opens each', async () => {
  const added = create(ContextAttachmentSchema, { id: 'a3', name: 'New one', outline: { kind: AttachmentKind.CHART, fingerprint: 'n' } });
  const changed = create(ContextAttachmentSchema, { ...overview, outline: { ...overview.outline!, charts: ['Sales'], fingerprint: 'z' } });
  api.getSuggestion.mockResolvedValue({
    suggestion: { id: 's1', kind: SuggestionKind.CHANGE, status: SuggestionStatus.OPEN, entryId: 'e1', type: ContextType.PREFERENCE, name: 'Colors', reason: 'Better', suggestedBy: 'Ben', app: '', suggestedAt: timestampFromMs(0), mine: false },
    input: create(ContextInputSchema, { ...colors, attachments: [changed, added] }),
    entry: opened().entries[0],
    changedSince: false,
    moreHidden: false,
    connections: names,
  });
  api.listAffectedCharts.mockResolvedValue({
    charts: [{ where: { case: 'contextId', value: 'e9' }, name: 'Customers', dashboard: '', attachedTo: 'Growth' }],
    hidden: 0,
  });
  await render('/context/suggestions/s1');
  const board = within(await screen.findByRole('group', { name: 'Attached: Overview' }));
  expect(within(board.getByRole('group', { name: 'Now' })).getByRole('link').getAttribute('href')).toBe('/context/e1/attached/a1');
  const suggested = within(board.getByRole('group', { name: 'Suggested' }));
  expect(suggested.getByRole('link').getAttribute('href')).toBe('/context/suggestions/s1/attached/a1');
  expect(suggested.getByText(/What’s in it differs/)).toBeTruthy();
  const fresh = within(screen.getByRole('group', { name: 'Attached: New one' }));
  expect(within(fresh.getByRole('group', { name: 'Now' })).getByText('None')).toBeTruthy();
  const gone = within(screen.getByRole('group', { name: 'Attached: By region' }));
  expect(within(gone.getByRole('group', { name: 'Suggested' })).getByText('None')).toBeTruthy();
  expect(await screen.findByText(/attached to Growth/)).toBeTruthy();
});

test('the history says when what’s attached changed', () => {
  expect(changesFrom(colors, { ...colors, attachments: [overview] })).toBe('Changed the attachments');
});

const north = [{ filterId: 'f1', value: { value: { case: 'text' as const, value: { values: ['North'] } } } }];
const rowOf = (chart: object) => ({ id: 'r-1', content: { case: 'row' as const, value: { height: 360, split: 6, figures: [{ content: { case: 'chart' as const, value: chart } }] } } });
const linkTo = (id: string, kind: LinkKind, state: LinkState, name = '') => ({
  id: `l-${id}`,
  content: { case: 'link' as const, value: { kind, targetId: id, target: { state, name, connectionId: 'c1', config: pie, filters: [region] }, fixedValues: kind === LinkKind.CHART ? north : [] } },
});
const words = { id: 't1', content: { case: 'text' as const, value: { markdown: 'Read **this** first.' } } };
const sales = { id: 'g1', title: 'Sales', caption: 'Up north', connectionId: 'c1', query: 'SELECT sales', config: pie, filters: [region], fixedValues: north, canQuery: true };
/** An entry's copy of a document: text, a chart with a value, and one on a database that the user can't query. */
const guide = create(ContextAttachmentSchema, {
  id: 'a4',
  name: 'Guide',
  outline: { kind: AttachmentKind.DOCUMENT, charts: ['Sales', 'Costs'], connectionIds: ['c1', 'c2'], fingerprint: 'g' },
  content: {
    case: 'document',
    value: create(AttachedDocumentSchema, { blocks: [words, rowOf(sales), { ...rowOf({ id: 'g2', title: 'Costs', connectionId: 'c2' }), id: 'r-2' }] }),
  },
});
const withGuide = () => {
  // The SQL still has the chart's filter.
  const target = create(FilterTargetSchema, { target: 'main/where/region', place: 'main query', column: 'region', columnName: 'region', kind: FilterKind.TEXT });
  api.findFilters.mockResolvedValue({ targets: [target], unreadable: '' });
  api.getContext.mockResolvedValue(opened(create(ContextInputSchema, { ...colors, attachments: [{ ...guide, content: { case: undefined } }] })));
  api.getContextAttachment.mockResolvedValue({ attachment: guide, connections: names });
};

test('a document is attached with a copy of each chart it links to, and its other links stay', async () => {
  api.getChart.mockResolvedValue({ chart });
  const document = (blocks: object[]) => ({
    document: create(DocumentSchema, { id: 'k3', name: 'Guide', description: 'How to read them', blocks: blocks as [] }),
    imageUploads: { available: true, throughGlint: true },
  });
  api.createContext.mockResolvedValue({ entry: { id: 'e1' } });
  await render('/context/new');
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Colors' } });
  fireEvent.change(screen.getByLabelText('Meaning'), { target: { value: 'Like these.' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Everywhere' }));

  api.getDocument.mockResolvedValue(document([linkTo('k8', LinkKind.CHART, LinkState.NO_ACCESS)]));
  const refused = await pick('document', 'Guide');
  expect(await refused.findByText(/shows a chart that you can’t open/)).toBeTruthy();
  api.getDocument.mockResolvedValue(document([rowOf({ ...sales, canQuery: false })]));
  fireEvent.click(refused.getByRole('button', { name: /Guide/ }));
  expect(await refused.findByText(/can’t query the database of “Sales”/)).toBeTruthy();

  api.getDocument.mockResolvedValue(
    document([
      words,
      rowOf(sales),
      linkTo('k1', LinkKind.CHART, LinkState.OPEN, 'Refunds'),
      linkTo('k9', LinkKind.CHART, LinkState.DELETED),
      linkTo('k2', LinkKind.DASHBOARD, LinkState.OPEN, 'Shop'),
    ]),
  );
  fireEvent.click(refused.getByRole('button', { name: /Guide/ }));
  const attached = within(await screen.findByRole('group', { name: 'Guide' }));
  expect(attached.getByText('Document with Sales, Refunds')).toBeTruthy();
  expect(attached.getByLabelText<HTMLTextAreaElement>('What to notice').value).toBe('How to read them');
  fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
  await waitFor(() => expect(api.createContext).toHaveBeenCalled());
  const [{ content }] = (api.createContext.mock.calls[0]![0] as Sent).input.attachments as [Sent['input']['attachments'][0]];
  expect(content!.case).toBe('document');
  const blocks = (content!.value as { blocks: { content: { case: string; value: { figures: { content: { value: object } }[] } } }[] }).blocks;
  expect(blocks.map((b) => b.content.case)).toEqual(['text', 'row', 'row', 'link']);
  // The linked chart is now the entry's own, with the value it was shown with.
  expect(blocks[2]!.content.value.figures[0]!.content.value).toMatchObject({
    title: 'Refunds',
    connectionId: 'c1',
    query: 'SELECT refunds',
    fixedValues: [{ filterId: 'f1', value: { value: { value: { values: ['North'] } } } }],
  });
});

test('an attached document reads as written, with its values, and leaves the document that’s open alone', async () => {
  withGuide();
  const { store } = await render('/context/e1/attached/a4');
  expect((await screen.findByText('this')).tagName).toBe('STRONG');
  expect(screen.getByText('Attached document')).toBeTruthy();
  const shown = within(await screen.findByRole('figure', { name: 'Sales' }));
  expect(await shown.findByRole('img')).toBeTruthy();
  expect(shown.getByText('Region: North')).toBeTruthy();
  expect(shown.getByText('Up north')).toBeTruthy();
  expect(api.runQuery.mock.calls.map(([request]) => request as object)).toMatchObject([
    { connectionId: 'c1', query: 'SELECT sales', filters: [{ targets: ['main/where/region'], value: { value: { values: ['North'] } } }] },
  ]);
  expect(within(screen.getByRole('figure', { name: 'Costs' })).getByText('You can’t query this chart’s database.')).toBeTruthy();
  expect(store.getState().document).toMatchObject({ id: null, saved: null, runs: {} });
});

test('a document’s copy is changed inside its entry, its charts too', async () => {
  withGuide();
  api.updateContext.mockResolvedValue({ entry: { id: 'e1' } });
  const { store } = await render('/context/e1/edit');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit document Guide' }));
  expect(await screen.findByRole('textbox', { name: 'Document text' })).toBeTruthy();
  // A chart that the user can't query keeps its place, but can't be opened or duplicated.
  expect(screen.getByRole('button', { name: 'Remove Costs' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit Costs' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Duplicate Costs' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Edit Sales' }));
  // Its value there comes along.
  expect(await screen.findByRole('button', { name: /^Region: .*North/ })).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Chart name'), { target: { value: 'Net sales' } });
  const use = screen.getByRole('button', { name: 'Use this chart' });
  await waitFor(() => expect(use.getAttribute('aria-disabled')).toBe('false'));
  fireEvent.click(use);
  expect(await screen.findByRole('figure', { name: 'Net sales' })).toBeTruthy();

  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
  fireEvent.click(screen.getByRole('button', { name: 'Use this document' }));
  expect(await screen.findByText('Document with Net sales, Costs')).toBeTruthy();
  expect(store.getState().document.id).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(api.updateContext).toHaveBeenCalled());
  const [{ id, content }] = (api.updateContext.mock.calls[0]![0] as Sent).input.attachments as [Sent['input']['attachments'][0]];
  expect(id).toBe('a4');
  expect(content).toMatchObject({
    case: 'document',
    value: {
      blocks: [
        { id: 't1', content: { value: { markdown: 'Read **this** first.' } } },
        { content: { value: { figures: [{ content: { value: { id: 'g1', title: 'Net sales', caption: 'Up north', fixedValues: [{ filterId: 'f1' }] } } }] } } },
        { content: { value: { figures: [{ content: { value: { id: 'g2', title: 'Costs', query: '' } } }] } } },
      ],
    },
  });
});

test('a value whose filter is switched off is said to go from the document too', async () => {
  withGuide();
  const { store } = await render('/context/e1/edit');
  fireEvent.click(await screen.findByRole('button', { name: 'Edit document Guide' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Sales' }));
  await screen.findByRole('button', { name: /^Region: .*North/ });
  act(() => void store.dispatch(filterSwitchedOff('f1')));
  expect(await screen.findByText(/Region: North any more, so “Use this chart” takes that value out of the document/)).toBeTruthy();
});
