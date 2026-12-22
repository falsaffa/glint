import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { BookmarkKind } from '../../gen/glint/v1/bookmark_pb';
import { renderRoutes } from '../../test-utils';
import { BookmarkButton } from './BookmarkButton';
import { BookmarksMenu } from './BookmarksMenu';

const api = vi.hoisted(() => ({
  listBookmarks: vi.fn(),
  addBookmark: vi.fn(),
  removeBookmark: vi.fn(),
  reorderBookmarks: vi.fn(),
}));
vi.mock('../../api/clients', () => ({ bookmarkClient: api }));

const bookmark = (kind: BookmarkKind, id: string, name: string, chartType = '') => ({
  item: { kind, id },
  name,
  chartType,
  folderName: kind === BookmarkKind.FOLDER ? '' : 'Finance',
});
const revenue = bookmark(BookmarkKind.CHART, 'c1', 'Revenue', 'pie');
const overview = bookmark(BookmarkKind.DASHBOARD, 'd1', 'Overview');
const finance = bookmark(BookmarkKind.FOLDER, 'f1', 'Finance');

beforeEach(() => {
  let list = [revenue, overview, finance];
  const answer = () => Promise.resolve({ bookmarks: list });
  const same = (a: { id: string }, b: { id: string }) => a.id === b.id;
  api.listBookmarks.mockReset().mockImplementation(answer);
  api.addBookmark.mockReset().mockImplementation(({ item }: { item: { kind: BookmarkKind; id: string } }) => {
    list = [...list, bookmark(item.kind, item.id, 'Costs')];
    return answer();
  });
  api.removeBookmark.mockReset().mockImplementation(({ item }: { item: { id: string } }) => {
    list = list.filter((b) => !same(b.item, item));
    return answer();
  });
  api.reorderBookmarks.mockReset().mockImplementation(({ items }: { items: { id: string }[] }) => {
    list = items.map((item) => list.find((b) => same(b.item, item))!);
    return answer();
  });
});

function render() {
  const page = (
    <>
      <BookmarksMenu />
      <BookmarkButton target={{ kind: 'chart', id: 'c2', name: 'Costs' }} />
    </>
  );
  return renderRoutes([{ path: '*', element: page }], '/');
}

async function open() {
  const rendered = render();
  fireEvent.click(screen.getByRole('button', { name: 'Bookmarks' }));
  await screen.findByRole('link', { name: /Revenue/ });
  return rendered;
}

const names = () => screen.getAllByRole('link').map((link) => link.textContent);

test('lists bookmarks in order, each leading to its page', async () => {
  const { router } = await open();
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/charts/c1',
    '/dashboards/d1',
    '/browse/f1',
  ]);
  fireEvent.click(screen.getByRole('link', { name: /Overview/ }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/dashboards/d1'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('dragging a bookmark onto another takes its place', async () => {
  await open();
  const rows = screen.getAllByRole('listitem');
  fireEvent.dragStart(rows[2]!);
  fireEvent.dragOver(rows[0]!);
  expect(names()).toEqual(['Finance', 'RevenueFinance', 'OverviewFinance']);
  expect(api.reorderBookmarks).not.toHaveBeenCalled();
  fireEvent.drop(screen.getAllByRole('listitem')[0]!);
  expect(api.reorderBookmarks).toHaveBeenCalledExactlyOnceWith({
    items: [finance.item, revenue.item, overview.item],
  });

  // Letting go elsewhere puts it back.
  fireEvent.dragStart(screen.getAllByRole('listitem')[0]!);
  fireEvent.dragOver(screen.getAllByRole('listitem')[2]!);
  fireEvent.dragEnd(screen.getAllByRole('listitem')[2]!);
  expect(names()).toEqual(['Finance', 'RevenueFinance', 'OverviewFinance']);
  expect(api.reorderBookmarks).toHaveBeenCalledOnce();

  // Something else dragged over the list isn't taken.
  const over = createEvent.dragOver(screen.getAllByRole('listitem')[0]!);
  fireEvent(screen.getAllByRole('listitem')[0]!, over);
  expect(over.defaultPrevented).toBe(false);
});

test('the arrow keys move a bookmark, and stop at the ends', async () => {
  await open();
  const handle = screen.getByRole('button', { name: 'Move Overview' });
  fireEvent.keyDown(handle, { key: 'ArrowUp' });
  await waitFor(() => expect(names()[0]).toBe('OverviewFinance'));
  expect(screen.getByText('Overview is now 1 of 3')).toBeTruthy();
  fireEvent.keyDown(handle, { key: 'ArrowUp' });
  expect(api.reorderBookmarks).toHaveBeenCalledOnce();
});

test('a refused order goes back, and says why', async () => {
  await open();
  api.reorderBookmarks.mockRejectedValue(new Error('offline'));
  fireEvent.keyDown(screen.getByRole('button', { name: 'Move Overview' }), { key: 'ArrowUp' });
  expect(await screen.findByRole('alert')).toBeTruthy();
  await waitFor(() => expect(names()[0]).toBe('RevenueFinance'));
});

test('the icon adds and removes a bookmark', async () => {
  render();
  const button = await screen.findByRole('button', { name: 'Bookmark Costs' });
  expect(button.getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(button);
  // It shows at once, before the server answers.
  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(api.addBookmark).toHaveBeenCalledWith({ item: { kind: BookmarkKind.CHART, id: 'c2' } });
  await waitFor(() => expect(api.addBookmark.mock.settledResults[0]?.type).toBe('fulfilled'));
  fireEvent.click(button);
  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(api.removeBookmark).toHaveBeenCalledOnce();
});

test('removes a bookmark from the list, down to none', async () => {
  await open();
  for (const name of ['Revenue', 'Overview', 'Finance']) {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: `Remove the bookmark for ${name}` }));
  }
  expect(await screen.findByText('No bookmarks yet')).toBeTruthy();
});
