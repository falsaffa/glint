import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { BookmarkKind } from '../../gen/glint/v1/bookmark_pb';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { Role } from '../../gen/glint/v1/session_pb';
import { createStore } from '../../store';
import { renderRoutes } from '../../test-utils';
import { fetchBookmarks } from '../bookmarks/bookmarksSlice';
import { fetchCurrentUser } from '../session/sessionSlice';
import { sayings } from './greetings';
import { HomePage } from './HomePage';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  listConnections: vi.fn(),
  listBookmarks: vi.fn(),
  reorderBookmarks: vi.fn(),
  listRecentlyOpened: vi.fn(),
  search: vi.fn(),
}));
vi.mock('../../api/clients', () => ({
  bookmarkClient: api,
  connectionClient: api,
  searchClient: api,
  sessionClient: api,
}));

const bookmark = (kind: BookmarkKind, id: string, name: string, folderName = '') => ({
  item: { kind, id },
  name,
  chartType: '',
  folderName,
});
const result = (kind: SearchKind, id: string, name: string, folderPath: string[] = []) => ({
  kind,
  id,
  name,
  chartType: '',
  folderPath,
});

beforeEach(() => {
  api.listConnections.mockReset().mockResolvedValue({ connections: [{ id: 'c1', name: 'Shop' }] });
  api.listBookmarks.mockReset().mockResolvedValue({ bookmarks: [] });
  api.reorderBookmarks.mockReset();
  api.listRecentlyOpened.mockReset().mockResolvedValue({ results: [] });
  api.search.mockReset().mockResolvedValue({ results: [], total: 0 });
});
afterEach(() => vi.useRealTimers());

/** Renders the page for someone signed in, after the header has loaded their bookmarks. */
async function renderHome(role = Role.EDITOR) {
  api.getCurrentUser.mockResolvedValue({ user: { id: 'u1', name: 'Ada Admin', email: 'ada@example.com', role } });
  const store = createStore();
  await store.dispatch(fetchCurrentUser());
  await store.dispatch(fetchBookmarks());
  return renderRoutes(
    [
      { path: '/', element: <HomePage /> },
      { path: '*', element: null },
    ],
    '/',
    store,
  );
}

const links = (name: string) => within(screen.getByRole('region', { name })).getAllByRole('link');

test('greets the user for their time of day, and moves on when it does', async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 23, 11, 59, 30), toFake: ['Date', 'setInterval', 'clearInterval'] });
  await renderHome();
  expect(screen.getByRole('heading', { level: 1, name: 'Good morning, Ada' })).toBeTruthy();
  expect(sayings.morning.filter((saying) => screen.queryByText(saying))).toHaveLength(1);

  act(() => void vi.advanceTimersByTime(60_000));
  expect(screen.getByRole('heading', { level: 1, name: 'Good afternoon, Ada' })).toBeTruthy();
  expect(sayings.noon.filter((saying) => screen.queryByText(saying))).toHaveLength(1);
});

test('shows the first 10 bookmarks, in the user’s order, and says there are more', async () => {
  const many = Array.from({ length: 12 }, (_, i) => bookmark(BookmarkKind.CHART, `c${i}`, `Chart ${i}`, 'Finance'));
  api.listBookmarks.mockResolvedValue({
    bookmarks: [bookmark(BookmarkKind.FOLDER, 'f1', 'Finance'), bookmark(BookmarkKind.DASHBOARD, 'd1', 'Sales'), ...many],
  });
  await renderHome();
  expect(links('Bookmarks').map((link) => link.getAttribute('href'))).toEqual([
    '/browse/f1',
    '/dashboards/d1',
    ...many.slice(0, 8).map(({ item }) => `/charts/${item.id}`),
  ]);
  expect(screen.getByText(/The first 10 of 14/)).toBeTruthy();
});

test('a bookmark dragged onto another takes its place, among all of them', async () => {
  const many = Array.from({ length: 12 }, (_, i) => bookmark(BookmarkKind.CHART, `c${i}`, `Chart ${i}`));
  api.listBookmarks.mockResolvedValue({ bookmarks: many });
  await renderHome();
  const cards = () => within(screen.getByRole('region', { name: 'Bookmarks' })).getAllByRole('listitem');
  const drag = () => {
    fireEvent.dragStart(cards()[2]!);
    fireEvent.dragOver(cards()[0]!);
  };
  drag();
  expect(links('Bookmarks').slice(0, 3).map((link) => link.textContent)).toEqual(['Chart 2', 'Chart 0', 'Chart 1']);
  // Let go anywhere else, it goes back.
  fireEvent.dragEnd(cards()[0]!);
  expect(links('Bookmarks')[0]!.textContent).toBe('Chart 0');
  expect(api.reorderBookmarks).not.toHaveBeenCalled();

  api.reorderBookmarks.mockRejectedValueOnce(new Error('offline'));
  drag();
  fireEvent.drop(cards()[0]!);
  // The two that aren't shown keep their places.
  expect(api.reorderBookmarks).toHaveBeenCalledExactlyOnceWith({
    items: [2, 0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => many[i]!.item),
  });
  // It couldn't be saved, so it goes back, and says why.
  expect(await screen.findByRole('alert')).toBeTruthy();
  await waitFor(() => expect(links('Bookmarks')[0]!.textContent).toBe('Chart 0'));
});

test('says how to bookmark something, until something is', async () => {
  await renderHome();
  expect(screen.getByText(/with the bookmark icon beside its name/)).toBeTruthy();
  expect(screen.queryByText(/The first 10/)).toBeNull();
});

test('lists what was opened last, latest first', async () => {
  api.listRecentlyOpened.mockResolvedValue({
    results: [
      result(SearchKind.DASHBOARD, 'd1', 'Sales', ['Finance', 'Revenue']),
      result(SearchKind.CHART, 'c1', 'Orders', ['Finance']),
    ],
  });
  await renderHome();
  await screen.findByRole('link', { name: /Sales/ });
  expect(links('Recently opened').map((link) => [link.getAttribute('href'), link.textContent])).toEqual([
    ['/dashboards/d1', 'SalesDashboard in Finance › Revenue'],
    ['/charts/c1', 'OrdersChart in Finance'],
  ]);
  expect(api.search).not.toHaveBeenCalled();
});

test('shows someone new what changed last instead, without folders', async () => {
  api.search.mockResolvedValue({
    results: [result(SearchKind.FOLDER, 'f1', 'My Folder'), result(SearchKind.CHART, 'c1', 'Orders', ['Finance'])],
    total: 2,
  });
  await renderHome();
  await screen.findByRole('link', { name: /Orders/ });
  expect(links('Recently changed')).toHaveLength(1);
});

test('says what will be listed when there’s nothing at all', async () => {
  await renderHome();
  expect(await screen.findByText(/The charts, dashboards, and documents you open are listed here/)).toBeTruthy();
});

test('offers to try again when something doesn’t load', async () => {
  api.listBookmarks.mockRejectedValue(new Error('offline'));
  api.listRecentlyOpened.mockRejectedValue(new Error('offline'));
  await renderHome();
  expect(await screen.findByText('What you opened recently didn’t load')).toBeTruthy();
  expect(screen.getByText('Your bookmarks didn’t load')).toBeTruthy();

  api.listBookmarks.mockResolvedValue({ bookmarks: [bookmark(BookmarkKind.CHART, 'c1', 'Orders')] });
  api.listRecentlyOpened.mockResolvedValue({ results: [result(SearchKind.CHART, 'c2', 'Refunds')] });
  for (const button of screen.getAllByRole('button', { name: 'Try again' })) {
    fireEvent.click(button);
  }
  expect(await screen.findByRole('link', { name: /Orders/ })).toBeTruthy();
  expect(await screen.findByRole('link', { name: /Refunds/ })).toBeTruthy();
});

test('Create a chart starts one', async () => {
  const { router } = await renderHome();
  fireEvent.click(screen.getByRole('button', { name: 'Create a chart' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/query'));
});

test('Create a chart says why it’s off when there’s no database to query', async () => {
  api.listConnections.mockResolvedValue({ connections: [] });
  const { router } = await renderHome();
  const create = screen.getByRole('button', { name: 'Create a chart' });
  await waitFor(() => expect(create.getAttribute('aria-disabled')).toBe('true'));
  fireEvent.click(create);
  expect(router.state.location.pathname).toBe('/');
  fireEvent.mouseEnter(create);
  expect(await screen.findByText(/Ask an admin for Can query on one/)).toBeTruthy();
});

test('Viewers can’t create a chart, so aren’t offered to', async () => {
  await renderHome(Role.VIEWER);
  expect(screen.queryByRole('button', { name: 'Create a chart' })).toBeNull();
});
