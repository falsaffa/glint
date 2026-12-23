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

test('a dashboard is the right size from the first moment it shows, in a wide window or a narrow one', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars, 'By month': samples.line });
  // Notes the chart's size in every frame.
  await page.addInitScript(() => {
    const sizes = new Set<string>();
    Object.assign(window, { sizes });
    const look = () => {
      const box = document.querySelector('section[aria-label="By month"]')?.getBoundingClientRect();
      if (box) {
        sizes.add(`${Math.round(box.width)} × ${Math.round(box.height)}`);
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (const width of [1280, 500]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/dashboards/${dashboard.id}`);
    await expectDrawn(page.getByRole('region', { name: 'By month' }).getByRole('img'), lineColor);
    const sizes = await page.evaluate(() => [...(window as unknown as { sizes: Set<string> }).sizes]);
    expect(sizes, `at ${width} pixels wide`).toHaveLength(1);
  }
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

test('a dashboard’s chart opens from its title, and saves to the dashboard', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars, Orders: samples.table });
  await page.goto(`/dashboards/${dashboard.id}`);
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);

  await page.getByRole('region', { name: 'By region' }).getByRole('link', { name: 'By region' }).click();
  const name = page.getByRole('textbox', { name: 'Chart name' });
  await expect(name).toHaveValue('By region');
  // It opens with the dashboard's results, drawn.
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
  await name.fill('Sales by region');
  await page.getByRole('button', { name: 'Save to the dashboard' }).click();

  await expect(page).toHaveURL(`/dashboards/${dashboard.id}`);
  await expectDrawn(page.getByRole('region', { name: 'Sales by region' }).getByRole('img'), barColor);
  await page.reload();
  await expectDrawn(page.getByRole('region', { name: 'Sales by region' }).getByRole('img'), barColor);
  await expect(page.getByRole('region', { name: 'Orders' }).getByRole('cell', { name: 'West' })).toBeVisible();
});

test('a dashboard’s chart opens from its title while its query still runs', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  // The dashboard's own run never answers, as a slow query wouldn't yet.
  let runs = 0;
  await page.route('**/glint.v1.DashboardService/RunDashboardChart', async (route) => {
    runs += 1;
    if (runs > 1) {
      await route.continue();
    }
  });
  await page.goto(`/dashboards/${dashboard.id}`);
  await expect.poll(() => runs).toBe(1);
  await page.getByRole('region', { name: 'By region' }).getByRole('link', { name: 'By region' }).click();

  await expect(page.getByRole('textbox', { name: 'Chart name' })).toHaveValue('By region');
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
});

test('a chart still running when another is edited loads after coming back', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars, 'By month': samples.line });
  // Neither of the dashboard's own runs answers, as slow queries wouldn't yet.
  let runs = 0;
  await page.route('**/glint.v1.DashboardService/RunDashboardChart', async (route) => {
    runs += 1;
    if (runs > 2) {
      await route.continue();
    }
  });
  await page.goto(`/dashboards/${dashboard.id}`);
  await expect.poll(() => runs).toBe(2);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: 'Edit By region' }).click();
  await expect(page.getByRole('textbox', { name: 'Chart name' })).toHaveValue('By region');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
  await expectDrawn(page.getByRole('region', { name: 'By month' }).getByRole('img'), lineColor);
});

test('a dashboard’s chart saved as a new chart leaves the dashboard as it was', async ({ page, data }) => {
  const dashboard = await data.dashboard('Sales', { 'By region': samples.bars });
  await page.goto(`/dashboards/${dashboard.id}`);
  await page.getByRole('region', { name: 'By region' }).getByRole('link', { name: 'By region' }).click();
  await expect(page.getByRole('textbox', { name: 'Chart name' })).toHaveValue('By region');

  await chooseFromMenu(page.getByRole('button', { name: 'More ways to save' }), 'Save as a new chart…');
  const dialog = page.getByRole('dialog', { name: 'Save as a new chart' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Regions of my own');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('textbox', { name: 'Chart name' })).toHaveValue('Regions of my own');
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);

  await page.goto(`/dashboards/${dashboard.id}`);
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
});
