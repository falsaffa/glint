import { call } from '../support/api.ts';
import { expect, samples, test } from '../support/test.ts';

test('Home greets the user, and leads back to what they bookmarked and opened', async ({ page, data, request }) => {
  const dashboard = await data.dashboard('Weekly review', { 'By region': samples.bars });
  const chart = await data.chart('Orders by month', samples.line);
  await page.goto(`/dashboards/${dashboard.id}`);
  // Going to another address at once would cancel the request.
  const saved = page.waitForResponse('**/glint.v1.BookmarkService/AddBookmark');
  await page.getByRole('button', { name: 'Bookmark Weekly review' }).click();
  await saved;
  await page.goto(`/charts/${chart.id}`);
  await expect(page.getByRole('textbox', { name: 'Chart name' })).toHaveValue('Orders by month');

  const home = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' });
  await home.click();
  await expect(home).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1, name: /, Ada$/ })).toBeVisible();
  // Other tests open things too, so these are found by their folder.
  const bookmarks = page.getByRole('region', { name: 'Bookmarks' }).getByRole('link', { name: data.folder.name });
  await expect(bookmarks).toHaveCount(1);
  const recent = page.getByRole('region', { name: 'Recently opened' }).getByRole('link', { name: data.folder.name });
  await expect(recent).toHaveText([/^Orders by month/, /^Weekly review/]);

  await bookmarks.click();
  await expect(page).toHaveURL(`/dashboards/${dashboard.id}`);
  // Glint's name goes home too.
  await page.getByRole('link', { name: 'Glint', exact: true }).click();
  await recent.filter({ hasText: 'Orders by month' }).click();
  await expect(page).toHaveURL(`/charts/${chart.id}`);

  await home.click();
  await page.getByRole('button', { name: 'Create a chart' }).click();
  await expect(page).toHaveURL('/query');

  // The user is every test's, and Home shows only their first 10 bookmarks.
  await call(request, 'BookmarkService/RemoveBookmark', {
    item: { kind: 'BOOKMARK_KIND_DASHBOARD', id: dashboard.id },
  });
});

test('dragging a bookmark on Home changes the order, and stays that way', async ({ page, data, request }) => {
  const items: { kind: string; id: string }[] = [];
  for (const name of ['First', 'Second', 'Third']) {
    items.push({ kind: 'BOOKMARK_KIND_CHART', id: (await data.chart(name, samples.table)).id });
    await call(request, 'BookmarkService/AddBookmark', { item: items.at(-1) });
  }
  await page.goto('/');
  // Other tests bookmark things too, so these are found by their folder.
  const cards = page.getByRole('region', { name: 'Bookmarks' }).getByRole('listitem').filter({ hasText: data.folder.name });
  await expect(cards).toHaveText([/^First/, /^Second/, /^Third/]);

  const saved = page.waitForResponse('**/glint.v1.BookmarkService/ReorderBookmarks');
  await cards.filter({ hasText: 'Third' }).dragTo(cards.filter({ hasText: 'First' }));
  await expect(cards).toHaveText([/^Third/, /^First/, /^Second/]);
  // Dragging isn't clicking.
  await expect(page).toHaveURL('/');
  await saved;
  await page.reload();
  await expect(cards).toHaveText([/^Third/, /^First/, /^Second/]);

  // The user is every test's, and Home shows only their first 10 bookmarks.
  for (const item of items) {
    await call(request, 'BookmarkService/RemoveBookmark', { item });
  }
});

test('Home’s greeting follows the user’s own clock', async ({ page }) => {
  for (const [hour, hello] of [
    ['09', 'Good morning, Ada'],
    ['15', 'Good afternoon, Ada'],
    ['19', 'Good evening, Ada'],
    ['23', 'Hello, Ada'],
  ]) {
    await page.clock.setFixedTime(`2026-12-23T${hour}:00:00Z`);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: hello, exact: true })).toBeVisible();
  }
});

test('Home’s background rolls, but keeps still for anyone who asks for less motion', async ({ page }) => {
  const picture = () => page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const first = await picture();
  await expect.poll(picture).not.toBe(first);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // It's drawn, once.
  const blank = () =>
    page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      return data.every((value) => value === 0);
    });
  await expect.poll(blank).toBe(false);
  const still = await picture();
  await page.waitForTimeout(500);
  expect(await picture()).toBe(still);
});
