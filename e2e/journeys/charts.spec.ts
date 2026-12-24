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

test('a series’ value format applies to the tooltip without writing values on the chart', async ({ page, data }) => {
  const chart = await data.chart('Sales by region', samples.bars);
  const drawn = page.getByRole('img', { name: /bar chart of total by region/ });
  // The tooltip is inside the chart. Bars fill much of the plot, so its middle always has one beside it.
  const point = async () => {
    const box = (await drawn.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
  };
  const dollars = drawn.getByText(/^\$[\d,]+\.\d\d$/);

  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(drawn, barColor);
  await point();
  await expect(drawn.getByText('total', { exact: true })).toBeVisible();
  await expect(dollars).toHaveCount(0);

  await page.getByRole('tab', { name: 'Visualization' }).click();
  await page.getByRole('button', { name: 'Series', exact: true }).click();
  await page.getByRole('button', { name: 'More settings' }).click();
  await expect(page.getByRole('switch', { name: 'Write values on the chart' })).not.toBeChecked();
  await page.getByRole('combobox', { name: 'Value format' }).click();
  await page.getByRole('option', { name: 'Currency' }).click();
  await point();
  await expect(dollars).toBeVisible();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.reload();
  await expectDrawn(drawn, barColor);
  await point();
  await expect(dollars).toBeVisible();
});
