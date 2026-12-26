import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { NotificationTargetKind } from '../../gen/glint/v1/notification_pb';
import { renderRoutes } from '../../test-utils';
import { sessionEnded } from '../session/sessionSlice';
import { notificationPath, timeAgo } from './look';
import { checkEvery, NotificationsMenu } from './NotificationsMenu';

const api = vi.hoisted(() => ({
  listNotifications: vi.fn(),
  countUnreadNotifications: vi.fn(),
  markNotificationsRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ notificationClient: api, sessionClient: {} }));

/** Stands in for the browser's, so a test says what's in view. */
class Observer {
  static all = new Set<Observer>();
  targets = new Set<Element>();
  constructor(private callback: IntersectionObserverCallback) {
    Observer.all.add(this);
  }
  observe(target: Element) {
    this.targets.add(target);
  }
  disconnect() {
    Observer.all.delete(this);
  }
  /** Says that every watched element that matches is in view, or isn't. */
  static show(matches: (target: Element) => boolean, isIntersecting = true) {
    act(() => {
      for (const observer of [...Observer.all]) {
        const entries = [...observer.targets].filter(matches).map((target) => ({ target, isIntersecting }));
        observer.callback(entries as unknown as IntersectionObserverEntry[], observer as unknown as IntersectionObserver);
      }
    });
  }
}

const pageSize = 20;
let server: { id: number; read: boolean }[] = [];
const unread = () => server.filter((n) => !n.read).length;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Observer.all.clear();
  vi.stubGlobal('IntersectionObserver', Observer);
  server = [];
  api.countUnreadNotifications.mockReset().mockImplementation(async () => ({ unread: unread() }));
  api.listNotifications.mockReset().mockImplementation(async ({ before }: { before?: string }) => {
    const all = server.filter((n) => !before || n.id < Number(before)).sort((a, b) => b.id - a.id);
    return {
      notifications: all.slice(0, pageSize).map(({ id, read }) => ({
        id: String(id),
        title: `Person ${id} joined Glint`,
        detail: 'As an Editor, invited by Ada',
        target: { kind: NotificationTargetKind.USER, id: `u${id}` },
        createdAt: timestampFromMs(Date.now() - 5 * 60_000),
        read,
      })),
      more: all.length > pageSize,
      unread: unread(),
    };
  });
  api.markNotificationsRead.mockReset().mockImplementation(async ({ ids }: { ids: string[] }) => {
    server.forEach((n) => (n.read ||= ids.includes(String(n.id))));
    return { unread: unread() };
  });
  api.markAllNotificationsRead.mockReset().mockImplementation(async () => {
    server.forEach((n) => (n.read = true));
    return { unread: 0 };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Adds notifications, numbered up from 1. */
function add(count: number, read = false) {
  const from = server.length;
  for (let i = 1; i <= count; i++) {
    server.push({ id: from + i, read });
  }
}

async function open() {
  const rendered = renderRoutes([{ path: '*', element: <NotificationsMenu /> }], '/');
  fireEvent.click(await screen.findByRole('button', { name: /^Notifications/ }));
  await waitFor(() => expect(screen.queryByLabelText('Loading notifications')).toBeNull());
  return rendered;
}

const row = (id: number) => screen.getByRole('link', { name: new RegExp(`Person ${id} joined`) });
const isRead = (id: number) => within(row(id)).queryByRole('img', { name: 'Read' }) !== null;
const isRow = (...ids: number[]) => (target: Element) => ids.includes(Number((target as HTMLElement).dataset.seenId));
const isEnd = (target: Element) => !(target as HTMLElement).dataset.seenId;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

test('the bell counts what is unread, and looks again by itself', async () => {
  add(3);
  renderRoutes([{ path: '*', element: <NotificationsMenu /> }], '/');
  expect(await screen.findByRole('button', { name: 'Notifications, 3 unread' })).toBeTruthy();
  add(100);
  await wait(checkEvery);
  expect(screen.getByRole('button', { name: 'Notifications, 103 unread' })).toBeTruthy();
  expect(screen.getByText('99+')).toBeTruthy();
});

test('only those in view for a moment become read', async () => {
  add(10);
  await open();
  expect(isRead(10)).toBe(false);
  Observer.show(isRow(10, 9));
  await wait(500);
  // Scrolled past.
  Observer.show(isRow(9), false);
  expect(isRead(10)).toBe(false);
  await wait(800);
  expect([10, 9, 8].map(isRead)).toEqual([true, false, false]);
  expect(api.markNotificationsRead).toHaveBeenCalledExactlyOnceWith({ ids: ['10'] });
  expect(screen.getByRole('button', { name: 'Notifications, 9 unread' })).toBeTruthy();

  // Scrolling on reads the next ones, together.
  Observer.show(isRow(9, 8));
  await wait(1500);
  expect([10, 9, 8, 7].map(isRead)).toEqual([true, true, true, false]);
  expect(api.markNotificationsRead).toHaveBeenLastCalledWith({ ids: ['9', '8'] });
});

test('time in a hidden tab reads nothing', async () => {
  add(1);
  await open();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  Observer.show(isRow(1));
  await wait(5000);
  expect(isRead(1)).toBe(false);
  visibility.mockReturnValue('visible');
  await wait(1500);
  expect(isRead(1)).toBe(true);
  visibility.mockRestore();
});

test('scrolling to the end brings older ones, back to the first', async () => {
  add(30, true);
  await open();
  expect(screen.getAllByRole('link')).toHaveLength(pageSize);
  Observer.show(isEnd);
  await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(30));
  expect(api.listNotifications).toHaveBeenLastCalledWith({ before: '11' });
  expect(row(1)).toBeTruthy();
  // There are none before that.
  const calls = api.listNotifications.mock.calls.length;
  Observer.show(isEnd);
  expect(api.listNotifications).toHaveBeenCalledTimes(calls);
});

test('older ones that fail to load can be tried again', async () => {
  add(30);
  await open();
  api.listNotifications.mockRejectedValueOnce(new Error('offline'));
  Observer.show(isEnd);
  fireEvent.click(await screen.findByRole('button', { name: 'Load again' }));
  await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(30));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('all can be marked as read at once, those not loaded too', async () => {
  add(50);
  await open();
  api.markAllNotificationsRead.mockRejectedValueOnce(new Error('offline'));
  const all = screen.getByRole<HTMLButtonElement>('button', { name: 'Mark all as read' });
  fireEvent.click(all);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(isRead(50)).toBe(false);

  fireEvent.click(all);
  expect(await screen.findByRole('button', { name: 'Notifications' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(isRead(50)).toBe(true);
  expect(isRead(31)).toBe(true);
  expect(all.disabled).toBe(true);
});

test('clicking one reads it, opens what it is about, and closes the panel', async () => {
  add(2);
  const { router } = await open();
  fireEvent.click(row(1));
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings/users/u1'));
  expect(api.markNotificationsRead).toHaveBeenCalledExactlyOnceWith({ ids: ['1'] });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('new ones join an open panel, and what was read stays read', async () => {
  add(3);
  await open();
  Observer.show(isRow(3));
  await wait(1500);
  add(1);
  await wait(checkEvery);
  expect(screen.getAllByRole('link')).toHaveLength(4);
  expect([4, 3, 2].map(isRead)).toEqual([false, true, false]);
});

test('with none, it says what comes here', async () => {
  await open();
  expect(screen.getByText('No notifications yet')).toBeTruthy();
});

test('one person never sees another’s after signing out', async () => {
  add(3);
  const { store } = await open();
  act(() => void store.dispatch(sessionEnded()));
  expect(store.getState().notifications).toMatchObject({ items: null, unread: 0 });
});

test('each kind leads to its own page, or its list if it is gone', () => {
  expect(notificationPath({ kind: 'user', id: 'a' })).toBe('/settings/users/a');
  expect(notificationPath({ kind: 'group', id: 'a' })).toBe('/settings/groups/a');
  expect(notificationPath({ kind: 'group', id: '' })).toBe('/settings/groups');
  expect(notificationPath({ kind: 'chart', id: 'a' })).toBe('/charts/a');
  expect(notificationPath({ kind: 'dashboard', id: 'a' })).toBe('/dashboards/a');
  expect(notificationPath({ kind: 'folder', id: 'a' })).toBe('/browse/a');
  expect(notificationPath({ kind: 'chart', id: '' })).toBe('/browse');
  expect(notificationPath({ kind: 'auditLog', id: '' })).toBe('/settings/audit-log');
});

test('says how long ago, then the day', () => {
  const now = new Date(2026, 11, 23, 15, 0).getTime();
  const at = (...date: [number, number, number, number, number]) => timeAgo(new Date(...date).getTime(), now);
  expect(at(2026, 11, 23, 15, 0)).toBe('Just now');
  expect(at(2026, 11, 23, 14, 55)).toBe('5 min ago');
  expect(at(2026, 11, 23, 12, 30)).toBe('2 hr ago');
  expect(at(2026, 11, 22, 23, 59)).toBe('Yesterday');
  expect(at(2026, 11, 22, 0, 0)).toBe('Yesterday');
  expect(at(2026, 11, 21, 23, 59)).toMatch(/21/);
  expect(at(2026, 11, 21, 23, 59)).not.toMatch(/2026/);
  expect(at(2025, 11, 23, 15, 0)).toMatch(/2025/);
});
