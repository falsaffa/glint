import { bigQuery, bigQueryURL, sampleDatabase } from '../support/settings.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

test('an admin adds a connection and sees its tables', async ({ page }) => {
  const name = `Shop ${madeUpWord()}`;
  await page.goto('/settings/connections');
  await page.getByRole('link', { name: 'Add connection' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Host').fill(sampleDatabase.host);
  await page.getByLabel('Port').fill(String(sampleDatabase.port));
  await page.getByLabel('Database', { exact: true }).fill(sampleDatabase.database);
  await page.getByLabel('Username').fill(sampleDatabase.username);
  await page.getByRole('textbox', { name: 'Password' }).fill(sampleDatabase.password);
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('Glint can connect')).toBeVisible();
  await page.getByRole('button', { name: 'Add connection' }).click();

  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();
  await row.getByRole('link', { name: 'Query' }).click();
  await page.getByRole('tab', { name: 'Connection' }).click();
  await page.getByRole('textbox', { name: 'Find a table or column' }).fill('ordered');
  // Finding a column opens its table.
  const schema = page.getByRole('tree');
  await expect(schema.getByText('orders', { exact: true })).toBeVisible();
  await expect(schema.getByText('ordered_at')).toBeVisible();
});

test('a wrong password is explained, and nothing is added', async ({ page, problems }) => {
  const name = `Shop ${madeUpWord()}`;
  await page.goto('/settings/connections/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Host').fill(sampleDatabase.host);
  await page.getByLabel('Port').fill(String(sampleDatabase.port));
  await page.getByLabel('Database', { exact: true }).fill(sampleDatabase.database);
  await page.getByLabel('Username').fill(sampleDatabase.username);
  await page.getByRole('textbox', { name: 'Password' }).fill('wrong');
  await page.getByRole('button', { name: 'Add connection' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "That didn't work" })).toContainText(/password/i);
  problems.expect(/error response: 4\d\d .*CreateConnection$/);

  await page.goto('/settings/connections');
  await expect(page.getByRole('row').filter({ hasText: 'Sample shop' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
});

test('an admin adds a BigQuery connection from a key file, and sees its tables', async ({ page, request }) => {
  const name = `Warehouse ${madeUpWord()}`;
  const key = await (await request.get(`${bigQueryURL}/key`)).text();
  await page.goto('/settings/connections/new');
  await page.getByText('BigQuery', { exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);

  const box = page.getByLabel('Service account key');
  await box.fill('{"type": "authorized_user"}');
  await expect(page.getByText('This is a different kind of Google credential')).toBeVisible();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose file' }).click();
  await (await choosing).setFiles({ name: 'key.json', mimeType: 'application/json', buffer: Buffer.from(key) });
  // The key leaves the screen, and says which project it's from.
  await expect(page.getByText(bigQuery.account)).toBeVisible();
  await expect(box).toHaveCount(0);
  await expect(page.getByLabel('Project')).toHaveValue(bigQuery.project);

  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('Glint can connect')).toBeVisible();
  await page.getByRole('button', { name: 'Add connection' }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();
  await expect(row.getByText(`BigQuery, as ${bigQuery.account}`)).toBeVisible();

  // Editing keeps the key.
  await row.getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByText(bigQuery.account, { exact: true })).toBeVisible();
  await page.getByLabel('Most data one query can read').fill('5');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();

  await row.getByRole('link', { name: 'Query' }).click();
  await page.getByRole('tab', { name: 'Connection' }).click();
  const schema = page.getByRole('tree');
  await expect(schema.getByText('shop.orders', { exact: true })).toBeVisible();
  await expect(schema.getByText('shop.events_*', { exact: true })).toBeVisible();
});
