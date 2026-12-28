import type { Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { expect, samples, test } from '../support/test.ts';

/** Opens the header's list, and checks that it's under its icon, which is just left of the bell. */
async function openBookmarks(page: Page) {
  const button = page.getByRole('button', { name: 'Bookmarks', exact: true });
  const bell = page.getByRole('button', { name: /^Notifications/ });
  await expect(button).toBeVisible();
  const [left, right] = [(await button.boundingBox())!, (await bell.boundingBox())!];
  expect(left.y).toBe(right.y);
  expect(right.x - left.x - left.width).toBeGreaterThanOrEqual(0);
  expect(right.x - left.x - left.width).toBeLessThan(20);
  await button.click();
  const list = page.getByRole('dialog', { name: 'Bookmarks' });
  await expect(list).toBeVisible();
  return list;
}

test('bookmarks open from beside the bell, and can be arranged and removed there', async ({ page, data, request }) => {
  for (const name of ['Orders', 'Refunds']) {
    const { id } = await data.chart(name, samples.table);
    await call(request, 'BookmarkService/AddBookmark', { item: { kind: 'BOOKMARK_KIND_CHART', id } });
  }
  await page.goto('/account');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Bookmarks')).toHaveCount(0);
  const list = await openBookmarks(page);

  // Other tests bookmark things too, so these are found by their folder.
  const ours = list.getByRole('listitem').filter({ hasText: data.folder.name });
  await expect(ours).toHaveText([/Orders/, /Refunds/]);
  const saved = page.waitForResponse('**/glint.v1.BookmarkService/ReorderBookmarks');
  await ours.nth(1).getByRole('button', { name: 'Move Refunds' }).press('ArrowUp');
  await expect(ours).toHaveText([/Refunds/, /Orders/]);
  expect((await saved).ok()).toBe(true);

  await ours.nth(0).getByRole('button', { name: 'Remove the bookmark for Refunds' }).click();
  await expect(ours).toHaveText([/Orders/]);
  await ours.getByRole('link', { name: 'Orders' }).click();
  await expect(page).toHaveURL(/\/charts\//);
  await expect(list).toBeHidden();

  // The user is every test's, and Home shows only their first 10 bookmarks.
  await (await openBookmarks(page)).getByRole('button', { name: 'Remove the bookmark for Orders' }).click();
  await expect(ours).toHaveCount(0);
});

test('a Viewer has bookmarks in the header too', async ({ viewerPage }) => {
  await viewerPage.goto('/');
  await expect(await openBookmarks(viewerPage)).toContainText('Bookmark a chart, dashboard, document, or folder');
});
