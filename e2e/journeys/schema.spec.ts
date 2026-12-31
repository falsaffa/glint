import type { Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { clickHouseConnection } from '../support/clickhouse.ts';
import { mongoConnection } from '../support/mongodb.ts';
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

/** What chooses it. Its foreign keys lead elsewhere, so a click in the middle of its box may too. */
const nameOf = (page: Page, table: string) => box(page, table).locator('.glint-diagram-name');

const lines = (page: Page) => page.locator('.react-flow__edge');

async function expectAllInView(page: Page) {
  for (const name of ['customers', 'orders', 'order_items', 'products', 'refunds', 'best_sellers', 'support.tickets', 'support.canned_replies']) {
    await expect(box(page, name)).toBeInViewport({ ratio: 0.999 });
  }
}

/** Waits until the picture stops moving, so that places measured in it hold. */
async function expectStill(page: Page) {
  const where = () => page.locator('.react-flow__viewport').getAttribute('style');
  await expect(async () => {
    const before = await where();
    await page.waitForTimeout(100);
    expect(await where()).toBe(before);
  }).toPass({ timeout: 5000 });
}

/** Checks that a table is in the middle of the diagram, at full size, where choosing it brings it. */
const expectInMiddle = (page: Page, name: string) =>
  expect(async () => {
    const [area, table] = [(await page.locator('.glint-diagram').boundingBox())!, (await box(page, name).boundingBox())!];
    expect(Math.abs(table.x + table.width / 2 - area.x - area.width / 2)).toBeLessThan(3);
    expect(Math.abs(table.y + table.height / 2 - area.y - area.height / 2)).toBeLessThan(3);
    expect(table.width).toBeGreaterThanOrEqual(299);
  }).toPass({ timeout: 5000 });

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
  expect((await box(page, 'orders').boundingBox())!.width).toBeLessThan(250);
  await nameOf(page, 'orders').click();
  await expect(page).toHaveURL(/table=public\.orders/);
  await expectInMiddle(page, 'orders');
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'plain');
  await expect(box(page, 'products')).toHaveAttribute('data-look', 'faded');
  await expect(page.locator('.react-flow__edge:not(.glint-diagram-faded)')).toHaveCount(3);
  // Another one, though it's in view already.
  await nameOf(page, 'order_items').click();
  await expectInMiddle(page, 'order_items');
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'faded');
  await page.keyboard.press('Escape');
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'plain');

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

test('a foreign key in the diagram leads to the table it refers to, and Back returns', async ({ page, request }) => {
  await page.goto(`/schema/${await relatedConnection(request, newName())}`);
  await expectAllInView(page);
  await box(page, 'refunds').getByRole('button', { name: /^order_id/ }).click();
  await expect(box(page, 'order_items')).toHaveAttribute('data-look', 'chosen');
  await expectInMiddle(page, 'order_items');
  await box(page, 'order_items').getByRole('button', { name: /^product_id/ }).click();
  await expect(box(page, 'products')).toHaveAttribute('data-look', 'chosen');
  await expectInMiddle(page, 'products');
  await page.goBack();
  await expect(box(page, 'order_items')).toHaveAttribute('data-look', 'chosen');
  await page.goBack();
  await expect(box(page, 'refunds')).toHaveAttribute('data-look', 'chosen');

  // From the keyboard, and to its own table.
  await box(page, 'customers').getByRole('button', { name: /^referred_by/ }).focus();
  await page.keyboard.press('Enter');
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'chosen');
  await expectInMiddle(page, 'customers');

  // Its line leads there too. A column that refers to nothing only chooses its table.
  await page.getByRole('button', { name: 'Show everything' }).click();
  await expectAllInView(page);
  await expectStill(page);
  const line = lines(page).filter({ hasText: 'support.tickets.customer_id' }).locator('.react-flow__edge-interaction');
  const start = await line.evaluate((path: SVGPathElement) => {
    const { x, y } = path.getPointAtLength(20).matrixTransform(path.getScreenCTM()!);
    return { x, y };
  });
  const area = (await page.locator('.glint-diagram').boundingBox())!;
  await page.mouse.click(area.x + 10, area.y + 10);
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'plain');
  // Dragged, it moves the picture as the background does.
  const left = (await box(page, 'customers').boundingBox())!.x;
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await box(page, 'customers').boundingBox())!.x - left)).toBe(60);
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'plain');
  // A click at the very moment a drag ends is part of the drag.
  await expectStill(page);
  await page.mouse.click(start.x + 60, start.y);
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'chosen');
  await expectInMiddle(page, 'customers');
  await page.getByRole('button', { name: 'Show everything' }).click();
  await expectAllInView(page);
  await box(page, 'refunds').getByText('reason').click();
  await expect(box(page, 'refunds')).toHaveAttribute('data-look', 'chosen');

  // A table that the chosen schemas leave out comes back.
  await page.getByRole('combobox', { name: 'Only these schemas' }).click();
  await page.getByRole('option', { name: 'support' }).click();
  await expect(page.locator('.glint-diagram-table')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await box(page, 'support.tickets').getByRole('button', { name: /^customer_id/ }).click();
  await expect(box(page, 'customers')).toHaveAttribute('data-look', 'chosen');
  await expect(page.locator('.glint-diagram-table')).toHaveCount(8);
});

test('a column in foreign keys to two tables asks which to go to', async ({ page, request }) => {
  await page.goto(`/schema/${await relatedConnection(request, newName(), largeDatabase)}?table=archive.old_30`);
  await box(page, 'archive.old_30').getByRole('button', { name: /^part_id/ }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['shop.part_001', 'archive.old_29']);
  await expect(box(page, 'archive.old_30')).toHaveAttribute('data-look', 'chosen');
  await page.getByRole('menuitem', { name: 'archive.old_29' }).click();
  await expect(box(page, 'archive.old_29')).toHaveAttribute('data-look', 'chosen');
  await expect(page.getByText(/^archive\.old_29 and what it connects to/)).toBeVisible();
  await page.goBack();
  await expect(box(page, 'archive.old_30')).toHaveAttribute('data-look', 'chosen');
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
  await nameOf(page, 'shop.part_001').click();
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

test('a MongoDB connection shows its collections, and how many documents have each field', async ({ page, request }) => {
  await page.goto(`/schema/${await mongoConnection(request)}`);
  // Without foreign keys, the list opens first. Collections are named without their one database.
  await expect(page.getByText(/^\d+ collections$/)).toBeVisible();
  await page.getByRole('button', { name: /^orders/ }).click();
  const orders = page.getByRole('table', { name: 'Columns of orders' });
  await expect(orders.getByRole('columnheader', { name: 'In sampled documents' })).toBeVisible();
  await expect(orders.getByRole('row', { name: /^_id/ })).toContainText('100%');
  await orders.scrollIntoViewIfNeeded();
  await page.getByRole('link', { name: 'Show in diagram' }).click();
  await expect(page.getByText('MongoDB has no foreign keys, so Glint can’t tell how its collections connect.')).toBeVisible();
  await expect(box(page, 'orders')).toHaveAttribute('data-look', 'chosen');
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
  // A finger's own touches, since on Linux the browser's scroll gesture touches down and lifts without moving.
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle] });
  for (let moved = 5; moved <= 80; moved += 5) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...middle, x: middle.x + moved }] });
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  expect((await box(page, 'orders').boundingBox())!.x).toBeGreaterThan(left + 40);

  await page.getByRole('button', { name: 'Show everything' }).tap();
  await expectAllInView(page);
  await nameOf(page, 'orders').tap();
  await expect(box(page, 'orders')).toHaveAttribute('data-look', 'chosen');
  await context.close();
});
