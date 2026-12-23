import { sampleDatabase } from '../support/settings.ts';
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
