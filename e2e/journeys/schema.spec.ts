import { call } from '../support/api.ts';
import { relatedConnection } from '../support/schema.ts';
import { editorSession } from '../support/settings.ts';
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
  await expect(page.getByText(/^Refreshed (just now|\d+ min ago)$/)).toBeVisible();

  // The key goes to the search, from anywhere on the page.
  await page.keyboard.press('/');
  await page.keyboard.type('ordered');
  await expect(page.getByText('1 of 8 tables')).toBeVisible();
  const orders = page.getByRole('table', { name: 'Columns of orders' });
  await expect(orders.locator('mark')).toHaveText('ordered');

  // Two of its columns refer to customers, which the search left out.
  await orders.getByRole('row', { name: /billed_to/ }).getByRole('link', { name: 'customers.id' }).click();
  await expect(page).toHaveURL(/\?table=public\.customers$/);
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
  await expect(page).toHaveURL(/\?table=public\.customers$/);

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
