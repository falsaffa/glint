import { expectDrawn } from '../support/chart.ts';
import { barColor, expect, lineColor, samples, test } from '../support/test.ts';

test('a saved chart draws the first time its link is opened', async ({ page, data }) => {
  const chart = await data.chart('Sales by region', samples.bars);
  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region, with 4 categories/ }), barColor);
});

test('a saved chart draws again after reloading', async ({ page, data }) => {
  const chart = await data.chart('Sales by month', samples.line);
  await page.goto(`/charts/${chart.id}`);
  const drawn = page.getByRole('img', { name: /line chart of total by month/ });
  await expectDrawn(drawn, lineColor);
  await page.reload();
  await expectDrawn(drawn, lineColor);
});

test('a saved chart opens from Browse', async ({ page, data }) => {
  await data.chart('Sales by region', samples.bars);
  await page.goto(`/browse/${data.folder.id}`);
  await page.getByRole('link', { name: 'Sales by region' }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
});

test('a saved table shows its rows', async ({ page, data }) => {
  const chart = await data.chart('Orders', samples.table);
  await page.goto(`/charts/${chart.id}`);
  await expect(page.getByRole('cell', { name: 'West' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '210' })).toBeVisible();
});
