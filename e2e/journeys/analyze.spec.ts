import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { barColor, expect, samples, test } from '../support/test.ts';

test('a chart whose last week is lower says so under Analyze', async ({ page, data }) => {
  const chart = await data.chart('Daily sales', samples.daily);
  await page.goto(`/charts/${chart.id}`);
  await expectDrawn(page.getByRole('img', { name: /bar chart of sales by day/ }), barColor);
  await page.getByRole('tab', { name: 'Analyze' }).click();

  const panel = page.getByRole('tabpanel', { name: 'Analyze' });
  await expect(panel.getByRole('heading', { name: 'Different' })).toBeVisible();
  await expect(panel.getByText(/^Lower than expected\. The last 7 days, April 6 to 12, averaged/)).toBeVisible();
  await expect(panel.getByText(/^At 95%, a week has to be about [\d.]+% off to count as different\.$/)).toBeVisible();

  const week = panel.getByRole('button', { name: /^April 6 to 12 Lower/ });
  await week.click();
  await expect(week).toHaveAttribute('aria-pressed', 'true');

  // Its lines are on the chart, which hasn't changed.
  const range = panel.getByRole('switch', { name: 'Expected range' });
  await expect(range).toBeChecked();
  await range.click();
  await expect(range).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Saved' })).toBeDisabled();

  await panel.getByText('99%').click();
  await expect(panel.getByText(/^At 99%, a week has to be about/)).toBeVisible();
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
  await expect(viewerPage.getByRole('heading', { name: 'Different' })).toBeVisible();
});
