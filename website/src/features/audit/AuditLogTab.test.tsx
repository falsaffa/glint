import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  AuditAction,
  AuditActorKind,
  AuditEventSchema,
  AuditKind,
  AuditOutcome,
  AuditTargetKind,
  type AuditEvent,
} from '../../gen/glint/v1/audit_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { renderRoutes } from '../../test-utils';
import { AuditLogTab } from './AuditLogTab';
import { actorName, sentence } from './wording';

const api = vi.hoisted(() => ({
  listAuditEvents: vi.fn(),
  getAuditEvent: vi.fn(),
  getAuditSettings: vi.fn(),
  updateAuditSettings: vi.fn(),
  countOldAuditEvents: vi.fn(),
  listUsers: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ auditClient: api, settingsClient: api, sessionClient: {} }));

/** Stands in for the browser's, which says when the end of the list is near. */
let reachEnd = () => {};
class Observer {
  constructor(callback: IntersectionObserverCallback) {
    reachEnd = () => act(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
  }
  observe() {}
  disconnect() {}
}

const ada = { id: 'u1', name: 'Ada', email: 'ada@example.com', role: Role.ADMIN, groups: [], identityIssuers: [], managedBy: [] };
const ben = { ...ada, id: 'u2', name: 'Ben', email: 'ben@example.com' };
const event = (init: Exclude<MessageInitShape<typeof AuditEventSchema>, AuditEvent>) =>
  create(AuditEventSchema, {
    actor: { kind: AuditActorKind.USER, id: 'u1', name: 'Ada', email: 'ada@example.com' },
    at: timestampFromMs(Date.now()),
    ...init,
  });
const chart = { kind: AuditTargetKind.CHART, id: 'c1', name: 'Payroll' };

let log: AuditEvent[] = [];
const settings = { enabled: true, recordQueries: false, keepDays: 30 };

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', Observer);
  log = [
    event({
      id: '9',
      kind: AuditKind.SHARING,
      action: AuditAction.CONTENT_SHARED,
      target: chart,
      changes: [{ what: 'Ben', after: 'Viewer' }],
      ip: '203.0.113.9',
      browser: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Gecko/20100101 Firefox/145.0',
    }),
    event({ id: '8', kind: AuditKind.SIGN_IN, action: AuditAction.SIGNED_IN, detail: 'With a passkey' }),
  ];
  api.listAuditEvents.mockReset().mockImplementation(async () => ({ events: log, more: false }));
  api.getAuditEvent.mockReset().mockImplementation(async ({ id }: { id: string }) => ({
    event: log.find((e) => e.id === id),
    canOpen: true,
    canOpenQueryFor: true,
  }));
  api.getAuditSettings.mockReset().mockResolvedValue({ settings });
  api.updateAuditSettings.mockReset().mockImplementation(async (request: object) => request);
  api.countOldAuditEvents.mockReset().mockResolvedValue({ count: 0n });
  api.listUsers.mockReset().mockResolvedValue({ users: [ada, ben], invitations: [], emailConfigured: true });
});
afterEach(() => vi.unstubAllGlobals());

async function open(path = '/settings/audit-log') {
  const rendered = renderRoutes([{ path: '*', element: <AuditLogTab /> }], path);
  await waitFor(() => expect(screen.queryByLabelText('Loading the audit log')).toBeNull());
  return rendered;
}
const asked = () => api.listAuditEvents.mock.lastCall![0] as Record<string, unknown>;

test('lists who did what, and opens to show the rest', async () => {
  await open();
  expect(screen.getByText('Recording activity. Queries aren’t recorded. Kept for 30 days.')).toBeTruthy();
  const lines = within(screen.getByRole('list', { name: 'Today' })).getAllByRole('button');
  expect(lines.map((line) => line.querySelector('.glint-audit-says')!.textContent)).toEqual([
    'Ada shared the chart Payroll with Ben',
    'Ada signed in with a passkey',
  ]);
  fireEvent.click(lines[0]!);
  expect(lines[0]!.getAttribute('aria-expanded')).toBe('true');
  for (const fact of ['Viewer', 'Ada, ada@example.com', '203.0.113.9', 'Firefox on Windows']) {
    expect(screen.getByText(fact)).toBeTruthy();
  }
  const link = await screen.findByRole('link', { name: 'Open Payroll' });
  expect(link.getAttribute('href')).toBe('/charts/c1');
  fireEvent.click(lines[0]!);
  expect(screen.queryByText('203.0.113.9')).toBeNull();
});

test('a query shows its SQL, its filters, how it ended, and the AI app that ran it', async () => {
  const query = { outcome: AuditOutcome.WORKED, rows: 12, durationMs: 34n, for: chart };
  log = [
    event({
      id: '7',
      kind: AuditKind.QUERIES,
      action: AuditAction.QUERY_RUN,
      app: 'Claude',
      browser: 'claude/1.0',
      target: { kind: AuditTargetKind.CONNECTION, id: 'd1', name: 'Warehouse' },
      query,
    }),
  ];
  api.getAuditEvent.mockResolvedValue({
    event: {
      ...log[0],
      query: {
        ...log[0]!.query,
        query: 'SELECT * FROM salaries',
        filters: [{ name: 'Region', targets: ['t'], value: { case: 'text', value: { values: ['North'], negated: false } } }],
      },
    },
    canOpen: false,
    canOpenQueryFor: true,
  });
  await open();
  const line = screen.getByRole('button', { name: /Ada ran a query on Warehouse for the chart Payroll/ });
  expect(within(line).getByText('Claude, with MCP')).toBeTruthy();
  fireEvent.click(line);
  expect(await screen.findByText('SELECT * FROM salaries')).toBeTruthy();
  expect(screen.getByText('12 rows in 34 ms')).toBeTruthy();
  expect(screen.getByText('Region').nextSibling!.textContent).toBe('North');
  expect(screen.getByText('claude/1.0')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Open Payroll' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Open Warehouse' })).toBeNull();
});

test('the queries of a dashboard are one line, which opens to each', async () => {
  const shop = { kind: AuditTargetKind.DASHBOARD, id: 'd1', name: 'Shop' };
  log = [AuditOutcome.WORKED, AuditOutcome.FAILED, AuditOutcome.WORKED].map((outcome, i) =>
    event({
      id: String(9 - i),
      kind: AuditKind.QUERIES,
      action: AuditAction.QUERY_RUN,
      detail: `Chart ${i}`,
      target: { kind: AuditTargetKind.CONNECTION, id: 'w', name: 'Warehouse' },
      query: { outcome, for: shop },
    }),
  );
  await open();
  const line = screen.getByRole('button', { name: /Ada ran 3 queries for the dashboard Shop.*Failed/ });
  fireEvent.click(line);
  const queries = within(screen.getByRole('list', { name: 'Queries' })).getAllByRole('button');
  expect(queries.map((q) => q.querySelector('.glint-audit-says')!.textContent)).toEqual(
    ['Chart 0', 'Chart 1', 'Chart 2'].map((chart) => `${chart}on Warehouse`),
  );
});

test('a kept result says so, and when it was read', async () => {
  const query = (id: string, keptFrom?: number) =>
    event({
      id,
      kind: AuditKind.QUERIES,
      action: AuditAction.QUERY_RUN,
      target: { kind: AuditTargetKind.CONNECTION, id: 'k1', name: 'Shop' },
      query: {
        query: 'SELECT 1',
        outcome: AuditOutcome.WORKED,
        rows: 4,
        durationMs: 0n,
        keptFrom: keptFrom === undefined ? undefined : timestampFromMs(keptFrom),
        for: { kind: AuditTargetKind.DASHBOARD, id: 'b1', name: 'Sales' },
      },
    });
  const at = new Date();
  at.setHours(0, 0, 0, 0);
  log = [query('9', at.getTime())];
  await open();
  fireEvent.click(screen.getByRole('button', { name: /saw a kept result from Shop for the dashboard Sales/ }));
  const time = at.toLocaleString(undefined, { timeStyle: 'short' });
  expect(await screen.findByText(`4 rows, already read from the database at ${time}`)).toBeTruthy();
  cleanup();

  log = [query('9', at.getTime()), query('8', at.getTime()), query('7')];
  await open();
  expect(screen.getByRole('button', { name: /ran 1 query and saw 2 kept results for the dashboard Sales/ })).toBeTruthy();
});

test('filters are in the address, and come from it', async () => {
  const { router } = await open('/settings/audit-log?who=u2&about=yes&kind=queries&when=this-day&q=salaries');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  expect(asked()).toMatchObject({
    userId: 'u2',
    includeAbout: true,
    kind: AuditKind.QUERIES,
    from: timestampFromMs(today.getTime()),
    search: 'salaries',
  });
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Who' }).value).toBe('Ben (ben@example.com)'));
  expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Include what others did to Ben' }).checked).toBe(true);
  expect(screen.getByRole('button', { name: 'When: Today' })).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Clear the dates' }));
  await waitFor(() => expect(asked().from).toBeUndefined());
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bonus ' } });
  await waitFor(() => expect(asked().search).toBe('bonus'));
  expect(router.state.location.search).toBe('?who=u2&about=yes&kind=queries&q=bonus');

  // A new visit without them, such as from a notification, has none.
  await act(() => router.navigate('/settings/audit-log'));
  await waitFor(() => expect(asked()).toMatchObject({ userId: '', kind: AuditKind.UNSPECIFIED, search: '' }));
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
});

test('says why there is nothing', async () => {
  log = [];
  await open('/settings/audit-log?q=nobody');
  expect(screen.getByText('Nothing matches')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(asked().search).toBe(''));
  expect(await screen.findByText('Nothing yet')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
});

test('says when it is off', async () => {
  log = [];
  api.getAuditSettings.mockResolvedValue({ settings: { ...settings, enabled: false } });
  await open();
  expect(await screen.findByText('The audit log is off')).toBeTruthy();
});

test('loads older entries near the end, and tries again only when asked', async () => {
  const older = event({ id: '3', action: AuditAction.SIGNED_OUT });
  api.listAuditEvents.mockImplementation(async ({ before }: { before: string }) =>
    before ? { events: [older], more: false } : { events: log, more: true },
  );
  await open();
  api.listAuditEvents.mockRejectedValueOnce(new Error('offline'));
  reachEnd();
  fireEvent.click(await screen.findByRole('button', { name: 'Load again' }));
  expect(await screen.findByText(/signed out/)).toBeTruthy();
  expect(asked().before).toBe('8');
  expect(screen.queryByRole('button', { name: 'Load again' })).toBeNull();
});

test('options: queries need the log, and keeping less asks first', async () => {
  await open();
  fireEvent.click(await screen.findByRole('button', { name: 'Options' }));
  const dialog = await screen.findByRole('dialog', { name: 'Audit log options' });
  const [keep, queries] = within(dialog).getAllByRole<HTMLInputElement>('switch');
  fireEvent.click(keep!);
  expect(queries!.disabled).toBe(true);
  fireEvent.click(keep!);
  fireEvent.click(queries!);

  const days = within(dialog).getByRole('textbox', { name: 'Keep entries for' });
  const save = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Save' });
  fireEvent.change(days, { target: { value: '6' } });
  expect(within(dialog).getByText('Choose from 7 to 3,650 days')).toBeTruthy();
  expect(save.disabled).toBe(true);

  api.countOldAuditEvents.mockResolvedValue({ count: 1204n });
  fireEvent.change(days, { target: { value: '7' } });
  fireEvent.click(save);
  expect(await within(dialog).findByText('This deletes 1,204 entries')).toBeTruthy();
  expect(api.updateAuditSettings).not.toHaveBeenCalled();
  const lists = api.listAuditEvents.mock.calls.length;
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete and save' }));
  expect(await screen.findByText('Recording activity and every query. Kept for 7 days.')).toBeTruthy();
  expect(api.updateAuditSettings).toHaveBeenCalledWith({ settings: { enabled: true, recordQueries: true, keepDays: 7 } });
  // The change is an entry itself.
  await waitFor(() => expect(api.listAuditEvents.mock.calls.length).toBe(lists + 1));
});

test('every action has words of its own', () => {
  const actions = Object.values(AuditAction).filter((a): a is AuditAction => typeof a === 'number' && a !== AuditAction.UNSPECIFIED);
  const said = actions.map((action) => {
    const e = event({ action, target: { ...chart, id: 'c2' }, detail: 'With a passkey', changes: [{ what: 'Ben', before: 'Old', after: 'New' }] });
    renderRoutes([{ path: '*', element: <p data-testid={`a${action}`}>{sentence(e).says}</p> }], '/');
    return screen.getByTestId(`a${action}`).textContent;
  });
  expect(new Set(said).size).toBe(actions.length);
  expect(said.filter((text) => /Someone|undefined|\bitem\b|doesn’t know/.test(text!))).toEqual([]);
});

test('names whoever did it, even without an account', () => {
  expect(actorName(event({ actor: { kind: AuditActorKind.COMMAND } }))).toBe('The glint command');
  expect(actorName(event({ actor: { kind: AuditActorKind.UNKNOWN, email: 'eve@example.com' } }))).toBe('eve@example.com');
});
