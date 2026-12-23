import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { barColor, expect, samples, test } from '../support/test.ts';

test('Analyze shows a chart’s patterns and summary, and its lines on the chart', async ({ page, data }) => {
  const chart = await data.chart('Daily sales', samples.daily);
  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(page.getByRole('img', { name: /bar chart of sales by day/ }), barColor);
  await page.getByRole('tab', { name: 'Analyze' }).click();

  const panel = page.getByRole('tabpanel', { name: 'Analyze' });
  await expect(panel.getByRole('table', { name: 'Summary' }).getByText('Average')).toBeVisible();
  await expect(panel.getByText(/^At 95%, a day has to be about [\d.]+% off to be outside the expected range\.$/)).toBeVisible();

  // Each way to compare has its own table.
  await panel.getByRole('img', { name: 'How patterns are compared' }).hover();
  await expect(page.getByText(/^Glint takes the average for each day of the week,/)).toBeVisible();
  const compareBy = panel.getByRole('combobox', { name: 'Compare by' });
  await expect(compareBy).toHaveValue('Day of the week');
  await expect(panel.getByRole('table', { name: 'Day of the week' }).getByRole('row', { name: /^Saturday [\d.]+% higher$/ })).toBeVisible();
  for (const [name, row] of [
    ['Week of the month', /^1 to 7 /],
    ['Month', /^January /],
    ['Quarter', /^Q1 /],
  ] as const) {
    await compareBy.click();
    await page.getByRole('option', { name, exact: true }).click();
    await expect(panel.getByRole('table', { name }).getByRole('row', { name: row })).toBeVisible();
  }

  // Its lines are on the chart, which hasn't changed.
  const range = panel.getByRole('switch', { name: 'Expected range' });
  await expect(range).toBeChecked();
  await range.click();
  await expect(range).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeDisabled();

  await panel.getByText('99%').click();
  await expect(panel.getByText(/^At 99%, a day has to be about/)).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(panel.getByRole('img', { name: 'What confidence means' })).toBeFocused();
  await expect(page.getByText(/about 1 in 20 by chance/)).toBeVisible();
});

test('someone who can only view a chart can analyze it too', async ({ request, data, viewerPage }) => {
  const chart = await data.chart('Daily sales', samples.daily);
  const { user } = await call<{ user: { id: string } }>(viewerPage.request, 'SessionService/GetCurrentUser');
  await call(request, 'ChartService/SetChartGrants', {
    chartId: chart.id,
    grants: [{ principal: { userId: user.id }, level: 'FOLDER_ACCESS_VIEWER' }],
  });
  await viewerPage.goto(`/charts/${chart.id}`);
  await expectDrawn(viewerPage.getByRole('img', { name: /bar chart of sales by day/ }), barColor);
  await viewerPage.getByRole('button', { name: 'Analyze' }).click();
  await expect(viewerPage.getByRole('table', { name: 'Day of the week' })).toBeVisible();
});

test('lines kept on a chart show when it opens again, and on a dashboard, until they’re taken off', async ({ page, data }) => {
  const chart = await data.chart('Daily sales', samples.daily);
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  const withLines = { name: /chart of sales by day.* It shows the expected range and trend\.$/ };
  const without = { name: /chart of sales by day, with 98 categories\.$/ };

  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(page.getByRole('img', without), barColor);
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await expect(page.getByRole('img', withLines)).toBeVisible();
  // They leave with the tab, unless they're kept.
  await page.getByRole('tab', { name: 'Visualization' }).click();
  await expect(page.getByRole('img', without)).toBeVisible();
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await page.getByRole('switch', { name: /^Keep on the chart/ }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.reload();
  await expectDrawn(page.getByRole('img', withLines), barColor);

  await page.goto(`/dashboards/${dashboard.id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await chooseFromMenu(page.getByRole('button', { name: 'Add', exact: true }), 'Copy a saved chart…');
  const dialog = page.getByRole('dialog', { name: 'Copy a saved chart' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: 'Daily sales' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await page.reload();
  await expectDrawn(page.getByRole('region', { name: 'Daily sales' }).getByRole('img', withLines), barColor);

  await page.goto(`/charts/${chart.id}`);
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await page.getByRole('switch', { name: /^Keep on the chart/ }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeVisible();
  await page.reload();
  await expectDrawn(page.getByRole('img', without), barColor);
});
