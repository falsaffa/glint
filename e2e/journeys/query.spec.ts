import { bigQueryConnection } from '../support/bigquery.ts';
import { clickHouseConnection } from '../support/clickhouse.ts';
import { expectDrawn } from '../support/chart.ts';
import { expect, madeUpWord, samples, test } from '../support/test.ts';

/** The first of Glint's chart colors, which a chart has until someone chooses another. */
const firstColor = '#7a45e0';

test('a query is written, run, charted, saved, and opened again', async ({ page, data }) => {
  const name = `Regions ${madeUpWord()}`;
  await page.goto(`/query/${data.connectionId}`);
  await page.getByRole('textbox', { name: 'SQL' }).fill(samples.bars.sql);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Table', { exact: true }).click();
  await expect(page.getByRole('cell', { name: 'North' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '300' })).toBeVisible();

  await page.getByText('Visualize', { exact: true }).click();
  const chart = page.getByRole('img', { name: /bar chart of total by region, with 4 categories/ });
  await expectDrawn(chart, firstColor);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save chart' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]+$/);
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible();

  await page.reload();
  await expectDrawn(chart, firstColor);
  await page.goto('/browse');
  await expect(page.getByRole('link', { name })).toBeVisible();
});

test('a mistake in the SQL is explained, and fixing it works', async ({ page, data }) => {
  await page.goto(`/query/${data.connectionId}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  await sql.fill('SELECT regoin FROM orders');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByText('column "regoin" does not exist')).toBeVisible();

  await sql.fill(samples.bars.sql);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByText('column "regoin" does not exist')).toBeHidden();
  await page.getByText('Table', { exact: true }).click();
  await expect(page.getByRole('cell', { name: 'North' })).toBeVisible();
});

test('a BigQuery query is run, charted, and explained when it’s wrong or reads too much', async ({ page, request }) => {
  await page.goto(`/query/${await bigQueryConnection(request)}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await sql.fill('SELECT nonsense');
  await run.click();
  await expect(page.getByText('Unrecognized name: nonsense')).toBeVisible();
  await expect(page.getByText('Line 1, column 8')).toBeVisible();

  await sql.fill('SELECT n FROM shop.huge');
  await run.click();
  await expect(page.getByText('This query would read 5.0 TB of data, and this connection allows 100 GB')).toBeVisible();

  await sql.fill('DELETE FROM shop.orders WHERE TRUE');
  await run.click();
  await expect(page.getByText('Glint only runs read-only queries')).toBeVisible();

  await sql.fill('SELECT status, COUNT(*) AS orders FROM shop.orders GROUP BY status');
  await run.click();
  await page.getByText('Table', { exact: true }).click();
  await expect(page.getByRole('cell', { name: 'refunded' })).toBeVisible();
  await page.getByText('Visualize', { exact: true }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of orders by status, with 3 categories/ }), firstColor);
});

test('a ClickHouse query is run, charted with its totals apart, and explained when it’s wrong', async ({ page, request }) => {
  await page.goto(`/query/${await clickHouseConnection(request, `Shop events ${madeUpWord()}`)}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await sql.fill("SELECT status, 'é' FROM orders WHERE");
  await run.click();
  await expect(page.getByText('Syntax error at the end of the query.')).toBeVisible();
  await expect(page.getByText('Line 1, column 37')).toBeVisible();

  await sql.fill('KILL QUERY WHERE 1');
  await run.click();
  await expect(page.getByText('Glint only runs read-only queries')).toBeVisible();

  await sql.fill('SELECT * FROM (SELECT status FROM orders SETTINGS final = 1)');
  await run.click();
  await expect(page.getByText('Move SETTINGS to the end of the query.')).toBeVisible();

  await sql.fill('SELECT status, count() AS orders FROM orders GROUP BY status WITH TOTALS ORDER BY status SETTINGS final = 1');
  await run.click();
  await page.getByText('Table', { exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'returned' })).toContainText('66');
  await expect(page.getByRole('rowgroup').filter({ hasText: 'Totals' })).toContainText('200');

  await page.getByText('Visualize', { exact: true }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of orders by status, with 3 categories/ }), firstColor);
  await expect(page.getByText('This chart leaves out the row from WITH TOTALS.')).toBeVisible();
});

test('a large ClickHouse result is counted in the SQL, with its settings still at the end', async ({ page, request }) => {
  await page.goto(`/query/${await clickHouseConnection(request, `Shop events ${madeUpWord()}`)}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  await sql.fill('SELECT number % 5 AS items FROM numbers(20000) SETTINGS max_threads = 1');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Visualize', { exact: true }).click();
  await expect(page.getByText('This shows only the first 10,000 rows')).toBeVisible();
  await page.getByRole('button', { name: 'Count in the SQL' }).click();
  await expect(sql).toContainText('ORDER BY itemsSETTINGS max_threads = 1');
  await expect(page.getByText('This shows only the first 10,000 rows')).toBeHidden();
  await expectDrawn(page.getByRole('img', { name: /^A distribution of 20,000 values of items/ }), firstColor);
  await page.getByText('Table', { exact: true }).click();
  await expect(page.getByRole('cell', { name: '4000', exact: true })).toHaveCount(5);
});
