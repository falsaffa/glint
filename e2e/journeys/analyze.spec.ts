import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { clickSwitch } from '../support/switches.ts';
import { barColor, expect, samples, test } from '../support/test.ts';

test('Analyze shows the numbers behind a chart, and draws those that are switched on', async ({ page, data }) => {
  const chart = await data.chart('Daily sales', samples.daily);
  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(page.getByRole('img', { name: /bar chart of sales by day/ }), barColor);
  await page.getByRole('tab', { name: 'Analyze' }).click();

  // The numbers show with nothing drawn yet.
  const panel = page.getByRole('tabpanel', { name: 'Analyze' });
  const trend = panel.getByRole('table', { name: 'Trend line' });
  await expect(trend.getByRole('row', { name: /^Start to end [\d,]+ to [\d,]+ \(−\d+%\)$/ })).toBeVisible();
  await expect(trend.getByRole('row', { name: /^R² 0\.\d\d$/ })).toBeVisible();
  await expect(panel.getByText(/^The line accounts for [\d.]+% of the ups and downs\./)).toBeVisible();
  const range = panel.getByRole('table', { name: 'Range' });
  await expect(range.getByRole('row', { name: /^Values inside \d\d of 98 \(\d\d%\)$/ })).toBeVisible();
  const summary = panel.getByRole('table', { name: 'Summary' });
  await expect(summary.getByRole('row', { name: 'Values 98' })).toBeVisible();
  await expect(panel.getByRole('switch', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('img', { name: /chart of sales by day, with 98 categories\.$/ })).toBeVisible();

  // Switched on, they're on the chart, which hasn't changed.
  for (const line of ['Average', 'Trend line', 'Range', 'Circle values outside it']) {
    await clickSwitch(page, line);
    await expect(panel.getByRole('switch', { name: line, exact: true })).toBeChecked();
  }
  const percentiles = panel.getByRole('combobox', { name: 'Percentiles' });
  await percentiles.fill('25th');
  await percentiles.press('Enter');
  await percentiles.press('Escape');
  await expect(panel.getByRole('listitem').filter({ hasText: /^25th [\d,]+$/ })).toBeVisible();
  await expect(page.getByRole('img', { name: /It shows the range, trend line, average, and 25th percentile\.$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeDisabled();

  // A range that holds more is wider.
  const width = async () => Number(/\((\d+)% of the average\)/.exec(await range.getByRole('row', { name: /^Width/ }).innerText())![1]);
  const at95 = await width();
  await panel.getByText('99%', { exact: true }).click();
  await expect.poll(width).toBeGreaterThan(at95);

  await panel.getByRole('switch', { name: /^Leave out the last value/ }).click();
  await expect(summary.getByRole('row', { name: 'Values 97' })).toBeVisible();
  await expect(panel.getByText('Sunday, April 12 is left out.')).toBeVisible();

  // What the numbers mean is explained, with the mouse and the keyboard.
  await panel.getByRole('img', { name: 'What R² means' }).hover();
  await expect(page.getByText(/values are close to the line, so it describes them well/)).toBeVisible();
  await panel.getByRole('radio', { name: '99%' }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(panel.getByRole('img', { name: 'What the range means' })).toBeFocused();
  await expect(page.getByText(/a few values are far from the rest/)).toBeVisible();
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
  await expect(viewerPage.getByRole('table', { name: 'Trend line' })).toBeVisible();
});

test('lines kept on a chart show when it opens again, and on a dashboard, until they’re taken off', async ({ page, data }) => {
  const chart = await data.chart('Daily sales', samples.daily);
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  const withLines = { name: /chart of sales by day.* It shows the trend line and 25th percentile\.$/ };
  const without = { name: /chart of sales by day, with 98 categories\.$/ };

  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(page.getByRole('img', without), barColor);
  await page.getByRole('tab', { name: 'Analyze' }).click();
  await clickSwitch(page, 'Trend line');
  const percentiles = page.getByRole('combobox', { name: 'Percentiles' });
  await percentiles.fill('25');
  await percentiles.press('Enter');
  await percentiles.press('Escape');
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

test('a chart that can’t draw the lines it keeps has no warning on a dashboard', async ({ page, data }) => {
  // Regions have no order for a trend line to follow.
  const byRegion = { ...samples.bars, config: { ...samples.bars.config, analysis: { series: 0, show: ['trend'] } } };
  const dashboard = await data.dashboard('Sales', { 'By region': byRegion });
  await page.goto(`/dashboards/${dashboard.id}`);
  const chart = page.getByRole('region', { name: 'By region' });
  await expectDrawn(chart.getByRole('img', { name: /bar chart/ }), barColor);
  await expect(chart.getByRole('alert')).toHaveCount(0);
});
