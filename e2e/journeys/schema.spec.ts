import type { Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { clickHouseConnection } from '../support/clickhouse.ts';
import { relatedConnection } from '../support/schema.ts';
import { editorSession, largeDatabase } from '../support/settings.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

// Names sort after "Sample shop", which other tests' new charts start on.
const newName = () => `Shop records ${madeUpWord()}`;

test('someone finds a column in a schema, and follows how its table connects to others', async ({ page, request }) => {
  const name = newName();
  await relatedConnection(request, name);
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Schema' }).click();
  await page.getByRole('combobox', { name: 'Database' }).click();
  await page.getByRole('option', { name }).click();
  await expect(page.getByText('8 tables', { exact: true })).toBeVisible();
  await page.getByText('Tables', { exact: true }).click();
  await expect(page.getByText(/^Refreshed (just now|\d+ min ago)$/)).toBeVisible();

  // The key goes to the search, from anywhere on the page.
  await page.keyboard.press('/');
  await page.keyboard.type('ordered');
  await expect(page.getByText('1 of 8 tables')).toBeVisible();
  const orders = page.getByRole('table', { name: 'Columns of orders' });
  await expect(orders.locator('mark')).toHaveText('ordered');

  // Two of its columns refer to customers, which the search left out.
  await orders.getByRole('row', { name: /billed_to/ }).getByRole('link', { name: 'customers.id' }).click();
  await expect(page).toHaveURL(/table=public\.customers/);
  const customers = page.getByRole('table', { name: 'Columns of customers' });
  await expect(customers.getByRole('row', { name: /referred_by/ })).toContainText('The customer who told them about us');
  for (const from of ['customers.referred_by', 'orders.customer_id', 'orders.billed_to', 'support.tickets.customer_id']) {
    await expect(page.getByRole('link', { name: from, exact: true })).toBeVisible();
  }

  // The address opens the same table, and Back returns to where the reference was.
  await page.reload();
  await expect(customers).toBeInViewport();
  await page.getByRole('link', { name: 'support.tickets.customer_id' }).click();
  await expect(page.getByRole('table', { name: 'Columns of support.tickets' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/table=public\.customers/);

  // Only one of the database's schemas.
  await page.getByRole('combobox', { name: 'Only these schemas' }).click();
  await page.getByRole('option', { name: 'support' }).click();
  await expect(page.getByText('2 of 8 tables')).toBeVisible();
});

test('a schema opens only for those who can query its connection', async ({ request, viewerPage, browser, problems }) => {
  const id = await relatedConnection(request, newName());
  await viewerPage.goto(`/schema/${id}`);
  await expect(viewerPage.getByText('Viewers don’t see schemas')).toBeVisible();
  await expect(viewerPage.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Schema' })).toHaveCount(0);

  await call(request, 'ConnectionService/SetConnectionGrants', { connectionId: id, principals: [] });
  const context = await browser.newContext({ storageState: editorSession });
  problems.watch(context);
  const page = await context.newPage();
  await page.goto(`/schema/${id}`);
  // Another database would look like this one, so none is opened in its place.
  const absent = page.getByText('This database isn’t here').or(page.getByText('You can’t query any databases yet.'));
  await expect(absent).toBeVisible();

  const { user } = await call<{ user: { id: string } }>(context.request, 'SessionService/GetCurrentUser');
  await call(request, 'ConnectionService/SetConnectionGrants', { connectionId: id, principals: [{ userId: user.id }] });
  await page.reload();
  await expect(page.getByText('8 tables', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh schema' })).toHaveCount(0);
  await context.close();
});

/** A table's box in the diagram, by its name. */
const box = (page: Page, name: string) =>
  page.locator('.glint-diagram-table').filter({ has: page.getByRole('button', { name: new RegExp(`^${name.replace('.', '\\.')}(\\W|$)`) }) });

const lines = (page: Page) => page.locator('.react-flow__edge');

async function expectAllInView(page: Page) {
  for (const name of ['customers', 'orders', 'order_items', 'products', 'refunds', 'best_sellers', 'support.tickets', 'support.canned_replies']) {
    await expect(box(page, name)).toBeInViewport({ ratio: 0.999 });
  }
}

test('the diagram shows how tables connect, and finds a column in them', async ({ page, request }) => {
  await page.goto(`/schema/${await relatedConnection(request, newName())}`);
  // Everything is in view, and each foreign key once: two between the same tables, one of two columns, and one from a table to itself.
  await expect(page.locator('.glint-diagram-table')).toHaveCount(8);
  await expect(lines(page)).toHaveCount(7);
  await expectAllInView(page);
  await expect(lines(page).locator('title').filter({ hasText: 'refunds.order_id → order_items.order_id' })).toHaveText(
    'refunds.order_id → order_items.order_id\nrefunds.line → order_items.line',
  );
  // Every column, without choosing anything.
  for (const [name, columns] of Object.entries({
    customers: ['id', 'email', 'name', 'referred_by'],
    orders: ['id', 'customer_id', 'billed_to', 'ordered_at'],
    refunds: ['id', 'order_id', 'line', 'reason'],
    'support.canned_replies': ['id', 'body'],
  })) {
    const rows = box(page, name).locator('.glint-diagram-row');
    await expect(rows).toHaveCount(columns.length);
    for (const [i, column] of columns.entries()) {
      await expect(rows.nth(i)).toContainText(column);
      await expect(rows.nth(i)).toBeInViewport({ ratio: 0.999 });
    }
  }

  // A click on it chooses it, and its connections stand out.
  await box(page, 'orders').click();
  await expect(page).toHaveURL(/table=public\.orders/);
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'plain');
  await expect(box(page, 'products')).toHaveAttribute('data-look', 'faded');
  await expect(page.locator('.react-flow__edge:not(.glint-diagram-faded)')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(box(page, 'products')).toHaveAttribute('data-look', 'plain');

  // Typing marks what matches where it is, and Enter goes to the first in the list.
  await page.keyboard.press('/');
  await page.keyboard.type('reas');
  await expect(box(page, 'refunds').locator('mark')).toHaveText('reas');
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'faded');
  await expect(page.getByRole('option')).toHaveText(['refunds.reason']);
  await page.keyboard.press('Enter');
  await expect(box(page, 'refunds')).toHaveAttribute('data-look', 'chosen');

  // The list has the same table open, and leads back.
  await page.getByText('Tables', { exact: true }).click();
  await expect(page.getByRole('table', { name: 'Columns of refunds' }).locator('mark')).toHaveText('reas');
  await page.getByRole('link', { name: 'Show in diagram' }).click();
  await expect(box(page, 'refunds')).toHaveAttribute('data-look', 'chosen');
});

test('the diagram works from the keyboard, and brings what’s reached into view', async ({ page, request }) => {
  await page.goto(`/schema/${await relatedConnection(request, newName())}`);
  await expect(box(page, 'customers')).toBeInViewport({ ratio: 0.999 });
  for (let i = 0; i < 6; i++) {
    await page.getByRole('button', { name: 'Zoom in' }).click();
  }
  const last = page.locator('.glint-diagram-name').last();
  const zoom = page.getByRole('button', { name: 'Zoom out' });
  await zoom.focus();
  await page.keyboard.press('Shift+Tab');
  while (!(await last.evaluate((element) => element === document.activeElement))) {
    await page.keyboard.press('Shift+Tab');
  }
  await expect(last).toBeInViewport({ ratio: 0.999 });
  await page.keyboard.press('Enter');
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Show everything' }).click();
  await expectAllInView(page);
});

test('a database with too many tables is explored from one of them, or a schema', async ({ page, request }) => {
  await page.goto(`/schema/${await relatedConnection(request, newName(), largeDatabase)}`);
  await expect(page.getByText('180 tables are too many for one picture')).toBeVisible();
  await page.getByRole('textbox', { name: 'Find a table or column' }).fill('part_002');
  await page.getByRole('option', { name: 'shop.part_002' }).click();
  // It refers to one, itself is referred to by three more parts, and ten of the archive's.
  await expect(page.getByText(/^shop\.part_002 and what it connects to, of 180 tables/)).toBeVisible();
  await expect(box(page, 'shop.part_001')).toBeVisible();
  const around = await page.locator('.glint-diagram-table').count();
  // Another goes on to its own connections.
  await box(page, 'shop.part_001').click();
  await expect(page.getByText(/^shop\.part_001 and what it connects to/)).toBeVisible();
  await expect(box(page, 'shop.part_003')).toBeVisible();
  expect(around).toBeLessThan(30);

  await page.getByRole('combobox', { name: 'Only these schemas' }).click();
  await page.getByRole('option', { name: 'shop' }).click();
  await expect(page.locator('.glint-diagram-table')).toHaveCount(150);
  await expect(page.getByText('30 foreign keys lead to tables that aren’t shown.')).toBeVisible();
});

test('without foreign keys, the list opens first, and the diagram says why it has no lines', async ({ page, request }) => {
  await page.goto(`/schema/${await clickHouseConnection(request, `Shop events ${madeUpWord()}`)}`);
  await expect(page.getByRole('button', { name: /MergeTree/ }).first()).toBeVisible();
  await page.getByText('Diagram', { exact: true }).click();
  await expect(page.getByText('ClickHouse has no foreign keys, so Glint can’t tell how its tables connect.')).toBeVisible();
  await expect(page.locator('.glint-diagram-table').first()).toBeInViewport();
  await expect(lines(page)).toHaveCount(0);
});

test('the diagram works by touch', async ({ browser, problems, request }) => {
  const id = await relatedConnection(request, newName());
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 420, height: 800 } });
  problems.watch(context);
  const page = await context.newPage();
  await page.goto(`/schema/${id}`);
  await expectAllInView(page);
  const area = (await page.locator('.glint-diagram').boundingBox())!;
  const middle = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  const width = async () => (await box(page, 'orders').boundingBox())!.width;
  const before = await width();
  const touch = await context.newCDPSession(page);
  await touch.send('Input.synthesizePinchGesture', { ...middle, scaleFactor: 3, gestureSourceType: 'touch' });
  expect(await width()).toBeGreaterThan(before * 2);
  const left = (await box(page, 'orders').boundingBox())!.x;
  await touch.send('Input.synthesizeScrollGesture', { ...middle, xDistance: 80, gestureSourceType: 'touch' });
  expect((await box(page, 'orders').boundingBox())!.x).toBeGreaterThan(left + 40);

  await page.getByRole('button', { name: 'Show everything' }).tap();
  await expectAllInView(page);
  await box(page, 'orders').tap();
  await expect(box(page, 'orders')).toHaveAttribute('data-look', 'chosen');
  await context.close();
});
