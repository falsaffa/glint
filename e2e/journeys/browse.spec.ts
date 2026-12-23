import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { barColor, expect, samples, test } from '../support/test.ts';

test('a chart is moved into a new folder, found there, and opened', async ({ page, data }) => {
  await data.chart('Sales by region', samples.bars);
  await page.goto(`/browse/${data.folder.id}`);
  await expect(page.getByRole('link', { name: 'Sales by region' })).toBeVisible();

  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  const creating = page.getByRole('dialog', { name: 'New folder' });
  await creating.getByRole('textbox', { name: 'Name' }).fill('Reports');
  await creating.getByRole('button', { name: 'Create folder' }).click();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await expect(page.getByText('This folder is empty.')).toBeVisible();

  await page.goto(`/browse/${data.folder.id}`);
  const row = page.getByRole('row').filter({ hasText: 'Sales by region' });
  await chooseFromMenu(row.getByRole('button', { name: 'Actions for Sales by region' }), 'Move…');
  const moving = page.getByRole('dialog', { name: 'Move Sales by region' });
  await moving.getByRole('button', { name: 'Reports' }).click();
  await moving.getByRole('button', { name: 'Move here' }).click();
  await expect(moving).toBeHidden();
  await expect(row).toHaveCount(0);

  await page.getByRole('table').getByRole('link', { name: 'Reports' }).click();
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  await page.getByRole('table').getByRole('link', { name: 'Sales by region' }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
});
