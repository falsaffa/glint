import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { clickHouseConnection } from '../support/clickhouse.ts';
import { bigQuery, bigQueryURL, clickHouse, sampleDatabase, sampleMongo } from '../support/settings.ts';
import { expect, madeUpWord, samples, test } from '../support/test.ts';

// The sample database has no SSL, and a new connection starts by needing it.
async function withoutSSL(page: Page) {
  await page.getByRole('combobox', { name: 'SSL' }).click();
  await page.getByRole('option', { name: 'Disable: never use SSL' }).click();
}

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
  await withoutSSL(page);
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

test('an admin sets how many queries run at once, and a dashboard’s charts take turns', async ({ page, request, data }) => {
  const name = `Shop ${madeUpWord()}`;
  await page.goto('/settings/connections/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Host').fill(sampleDatabase.host);
  await page.getByLabel('Port').fill(String(sampleDatabase.port));
  await page.getByLabel('Database', { exact: true }).fill(sampleDatabase.database);
  await page.getByLabel('Username').fill(sampleDatabase.username);
  await page.getByRole('textbox', { name: 'Password' }).fill(sampleDatabase.password);
  await withoutSSL(page);
  const atOnce = page.getByRole('textbox', { name: 'Queries at once' });
  await expect(atOnce).toHaveValue('8');
  await atOnce.fill('1');
  await page.getByRole('button', { name: 'Add connection' }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();

  // Each chart takes a second, and then counts how many of them are running.
  const word = madeUpWord();
  const sql = `SELECT (SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%${word}%') AS running FROM pg_sleep(1)`;
  const { connections } = await call<{ connections: { id: string; name: string }[] }>(request, 'ConnectionService/ListConnections');
  const titles = ['One', 'Two', 'Three', 'Four'];
  const { dashboard } = await call<{ dashboard: { id: string } }>(request, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: {
      name: 'Turns',
      charts: titles.map((title, i) => ({
        id: randomUUID(),
        title,
        connectionId: connections.find((c) => c.name === name)!.id,
        sql,
        config: JSON.stringify(samples.table.config),
        place: { column: (i % 2) * 16, row: Math.floor(i / 2) * 8, width: 16, height: 8 },
      })),
    },
  });
  const counts = async () => {
    const cells = titles.map((title) => page.getByRole('region', { name: title }).getByRole('cell', { name: /^\d+$/ }));
    for (const cell of cells) {
      await expect(cell).toBeVisible();
    }
    return Promise.all(cells.map(async (cell) => Number(await cell.textContent())));
  };
  await page.goto(`/dashboards/${dashboard.id}`);
  expect(await counts()).toEqual([1, 1, 1, 1]);

  // With more allowed, they run together.
  await page.goto('/settings/connections');
  await row.getByRole('link', { name: 'Edit' }).click();
  await expect(atOnce).toHaveValue('1');
  await atOnce.fill('4');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();
  await page.goto(`/dashboards/${dashboard.id}`);
  expect(Math.max(...(await counts()))).toBeGreaterThan(1);
});

test('a new connection always uses SSL, and a server without it is explained', async ({ page, problems }) => {
  const name = `Shop ${madeUpWord()}`;
  await page.goto('/settings/connections/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Host').fill(sampleDatabase.host);
  await page.getByLabel('Port').fill(String(sampleDatabase.port));
  await page.getByLabel('Database', { exact: true }).fill(sampleDatabase.database);
  await page.getByLabel('Username').fill(sampleDatabase.username);
  await page.getByRole('textbox', { name: 'Password' }).fill(sampleDatabase.password);
  await expect(page.getByRole('combobox', { name: 'SSL' })).toHaveValue('Require: always use SSL');
  await page.getByRole('button', { name: 'Add connection' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "That didn't work" })).toContainText("the server doesn't support SSL");
  problems.expect(/error response: 4\d\d .*CreateConnection$/);

  // Going without is a choice, never what happens when SSL fails.
  await page.goto('/settings/connections');
  await expect(page.getByRole('row').filter({ hasText: 'Sample shop' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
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
  await withoutSSL(page);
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

test('an admin adds a ClickHouse connection and sees its tables', async ({ page }) => {
  const name = `Shop events ${madeUpWord()}`;
  await page.goto('/settings/connections/new');
  await page.getByText('ClickHouse', { exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Host').fill(clickHouse.host);
  await expect(page.getByLabel('Port')).toHaveValue('8443');
  await withoutSSL(page);
  await expect(page.getByLabel('Port')).toHaveValue('8123');
  await page.getByLabel('Port').fill(String(clickHouse.port));
  await page.getByLabel('Username').fill(clickHouse.username);
  await page.getByRole('textbox', { name: 'Password' }).fill(clickHouse.password);
  // The database can stay as it starts, since every one that the user can read is listed.
  await expect(page.getByLabel('Database', { exact: true })).toHaveValue('default');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('Glint can connect')).toBeVisible();
  await page.getByRole('button', { name: 'Add connection' }).click();

  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();
  await row.getByRole('link', { name: 'Query' }).click();
  await page.getByRole('tab', { name: 'Connection' }).click();
  await expect(page.getByRole('tree').getByText('glint_e2e.orders', { exact: true })).toBeVisible();
});

test('a ClickHouse connection shows its tables, and an admin edits it', async ({ page, request, problems }) => {
  // After "Sample shop", since a new chart in other tests starts on the first connection.
  const name = `Shop events ${madeUpWord()}`;
  await clickHouseConnection(request, name);
  await page.goto('/settings/connections');
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByText('glint_e2e_reader on localhost:1244')).toBeVisible();

  await row.getByRole('link', { name: 'Query' }).click();
  await page.getByRole('tab', { name: 'Connection' }).click();
  const schema = page.getByRole('tree');
  await expect(schema.getByText('glint_e2e.paid_orders', { exact: true })).toBeVisible();
  const orders = schema.getByText('glint_e2e.orders', { exact: true });
  await expect(schema.getByTitle('ReplacingMergeTree')).toContainText('glint_e2e.orders');
  await orders.click();
  await expect(schema.getByTitle('Primary key. ClickHouse sorts by it, and rows can share one.')).toContainText('ordered_at');

  await page.goto('/settings/connections');
  await row.getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByText('The password and the data are sent unencrypted.')).toBeVisible();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText('Glint can connect')).toBeVisible();

  // The stored password never goes to another server by itself.
  await page.getByLabel('Port').fill('1245');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "That didn't work" })).toContainText('Enter the password again');
  problems.expect(/error response: 4\d\d .*UpdateConnection$/);

  await page.getByLabel('Port').fill('1244');
  await page.getByLabel('Queries at once').fill('4');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();
});

// A new chart starts on the first connection by name, so a MongoDB one is named
// to come after the SQL ones that other journeys write SQL for.
const mongoName = () => `Web orders ${madeUpWord()}`;

test('an admin adds a MongoDB connection from a connection string, and sees its collections', async ({ page }) => {
  const name = mongoName();
  await page.goto('/settings/connections/new');
  await page.getByText('MongoDB', { exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);

  // An option that would make Glint read a file of its own is refused by name.
  const pasted = page.getByLabel('Connection string');
  await pasted.fill(`${sampleMongo.connectionString}&tlsCAFile=/etc/ssl/cert.pem`);
  await expect(page.getByText('Glint can’t use tlsCAFile, because it names a file on Glint’s own server.')).toBeVisible();
  await expect(page.getByLabel('Address')).toHaveValue('');

  // A string Glint can use fills in the fields, and leaves the screen.
  await pasted.fill(sampleMongo.connectionString);
  await expect(pasted).toHaveValue('');
  await expect(page.getByLabel('Address')).toHaveValue(`127.0.0.1:${sampleMongo.port}`);
  await expect(page.getByLabel('Database', { exact: true })).toHaveValue(sampleMongo.database);
  await expect(page.getByLabel('Username')).toHaveValue(sampleMongo.username);
  await expect(page.getByLabel('Replica set')).toHaveValue('rs0');
  await expect(page.getByRole('combobox', { name: 'TLS' })).toHaveValue('Off: never use TLS');

  await page.getByRole('button', { name: 'Test connection' }).click();
  // The user can only read, so there's nothing to warn of.
  await expect(page.getByRole('alert').filter({ hasText: 'Glint can connect' })).toBeVisible();
  await expect(page.getByText('can change data')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add connection' }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByText('Synced', { exact: true })).toBeVisible();
  await expect(row.getByText(`MongoDB, as ${sampleMongo.username} on 127.0.0.1:${sampleMongo.port}`)).toBeVisible();

  await row.getByRole('link', { name: 'Query' }).click();
  await page.getByRole('tab', { name: 'Connection' }).click();
  await page.getByRole('textbox', { name: 'Find a table or column' }).fill('coupon');
  const schema = page.getByRole('tree');
  // A collection is named on its own, as queries name it.
  await expect(schema.getByText('orders', { exact: true })).toBeVisible();
  await expect(schema.getByText('In 40% of sampled documents')).toBeVisible();
});

test('a MongoDB user that can change data is warned about, and a wrong password is explained', async ({ page, problems }) => {
  await page.goto('/settings/connections/new');
  await page.getByText('MongoDB', { exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill(mongoName());
  await page.getByLabel('Address').fill(`127.0.0.1:${sampleMongo.port}`);
  await page.getByLabel('Database', { exact: true }).fill(sampleMongo.database);
  await page.getByLabel('Username').fill('glint');
  await page.getByRole('textbox', { name: 'Password' }).fill('wrong');
  await page.getByRole('combobox', { name: 'TLS' }).click();
  await page.getByRole('option', { name: 'Off: never use TLS' }).click();
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByRole('alert').filter({ hasText: "That didn't work" })).toContainText('password');
  problems.expect(/error response: 4\d\d .*TestConnection$/);

  await page.getByRole('textbox', { name: 'Password' }).fill('test');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await expect(page.getByText("This user can change data. Glint won't, but one with only the read role is safer.")).toBeVisible();
});
