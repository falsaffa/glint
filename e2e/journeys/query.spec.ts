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
