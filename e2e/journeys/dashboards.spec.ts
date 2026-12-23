import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { barColor, expect, lineColor, samples, test } from '../support/test.ts';

test('every chart draws the first time a dashboard’s link is opened', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', {
    'By region': samples.bars,
    'By month': samples.line,
    Orders: samples.table,
  });
  await page.goto(`/dashboards/${dashboard.id}`);
  await expect(page.getByRole('heading', { name: 'Sales' })).toBeVisible();
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
  await expectDrawn(page.getByRole('region', { name: 'By month' }).getByRole('img'), lineColor);
  await expect(page.getByRole('region', { name: 'Orders' }).getByRole('cell', { name: 'West' })).toBeVisible();
});

test('a chart added to a dashboard is still there after saving and reloading', async ({ page, data }) => {
  await data.chart('Monthly sales', samples.line);
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  await page.goto(`/dashboards/${dashboard.id}`);
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await chooseFromMenu(page.getByRole('button', { name: 'Add', exact: true }), 'Copy a saved chart…');
  const dialog = page.getByRole('dialog', { name: 'Copy a saved chart' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: 'Monthly sales' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();

  await page.reload();
  await expectDrawn(page.getByRole('region', { name: 'Monthly sales' }).getByRole('img'), lineColor);
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
});
