import { randomUUID } from 'node:crypto';

import { call } from '../support/api.ts';
import { bigQueryConnection } from '../support/bigquery.ts';
import { expectDrawn } from '../support/chart.ts';
import { clickSwitch } from '../support/switches.ts';
import { barColor, expect, samples, test } from '../support/test.ts';

test('a dashboard filter changes the charts linked to it, and only those', async ({ page, data, request }) => {
  const sql = `SELECT region, sum(amount) AS total FROM orders
    WHERE region IN ('North', 'South', 'East', 'West') GROUP BY region ORDER BY region`;
  const { targets } = await call<{ targets: { target: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql,
  });
  const chart = (title: string, column: number) => ({
    id: randomUUID(),
    title,
    connectionId: data.connectionId,
    sql,
    config: JSON.stringify(samples.bars.config),
    place: { column, row: 0, width: 16, height: 12 },
    filters: [{ id: randomUUID(), name: 'Region', kind: 'FILTER_KIND_TEXT', targets: [targets[0]!.target] }],
  });
  const linked = chart('Linked', 0);
  const other = chart('Not linked', 16);
  const { dashboard } = await call<{
    dashboard: { id: string; charts: { id: string; title: string }[] };
  }>(request, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: {
      name: 'Regions',
      charts: [linked, other],
      filters: [
        {
          id: randomUUID(),
          name: 'Where',
          kind: 'FILTER_KIND_TEXT',
          links: [{ chartId: linked.id, filterId: linked.filters[0]!.id }],
        },
      ],
    },
  });

  await page.goto(`/dashboards/${dashboard.id}`);
  const linkedChart = page.getByRole('region', { name: 'Linked', exact: true }).getByRole('img');
  const otherChart = page.getByRole('region', { name: 'Not linked', exact: true }).getByRole('img');
  await expectDrawn(linkedChart, barColor);
  await expectDrawn(otherChart, barColor);
  await expect(linkedChart).toHaveAccessibleName(/with 4 categories/);

  const ran: string[] = [];
  page.on('request', (sent) => {
    if (sent.url().endsWith('/RunDashboardChart')) {
      ran.push((sent.postDataJSON() as { chartId: string }).chartId);
    }
  });
  await page.getByRole('button', { name: /^Where: / }).click();
  const values = page.getByRole('combobox', { name: 'Values' });
  await values.fill('North');
  await values.press('Enter');
  // Closes the list of values, which covers Apply. The value stays.
  await values.press('Escape');
  await page.getByRole('button', { name: 'Apply' }).click();

  await expect(linkedChart).toHaveAccessibleName(/with 1 categories/);
  await expectDrawn(linkedChart, barColor);
  await expect(otherChart).toHaveAccessibleName(/with 4 categories/);
  // Glint gave the charts IDs of its own as it saved them.
  expect(ran).toEqual([dashboard.charts.find(({ title }) => title === linked.title)!.id]);

  // The value is in the address, so a link shows the same.
  await page.reload();
  await expect(linkedChart).toHaveAccessibleName(/with 1 categories/);
  await expect(otherChart).toHaveAccessibleName(/with 4 categories/);
});

test('a dashboard filter changes a chart of BigQuery data, with values from its column', async ({ page, data, request }) => {
  const connectionId = await bigQueryConnection(request);
  const sql = `SELECT status, COUNT(*) AS orders FROM shop.orders
    WHERE status IN ('paid', 'refunded', 'open') AND ordered_on >= DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY) GROUP BY status`;
  const { targets } = await call<{ targets: { target: string; columnName: string; written?: object }[] }>(
    request,
    'FilterService/FindFilters',
    { connectionId, sql },
  );
  expect(targets.map(({ columnName }) => columnName)).toEqual(['status', 'ordered_on']);
  expect(targets[1]!.written).toEqual({ relative: { kind: 'RELATIVE_KIND_LAST', count: 30, unit: 'TIME_UNIT_DAY' } });

  const filterIds = [randomUUID(), randomUUID()];
  const chartId = randomUUID();
  const { dashboard } = await call<{ dashboard: { id: string } }>(request, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: {
      name: 'Orders',
      charts: [
        {
          id: chartId,
          title: 'By status',
          connectionId,
          sql,
          config: JSON.stringify({
            version: 1,
            type: 'series',
            x: { column: 'status' },
            series: [{ type: 'bar', column: 'orders', color: barColor }],
          }),
          place: { column: 0, row: 0, width: 16, height: 12 },
          filters: [
            { id: filterIds[0], name: 'Status', kind: 'FILTER_KIND_TEXT', targets: [targets[0]!.target] },
            { id: filterIds[1], name: 'Ordered', kind: 'FILTER_KIND_DATE', targets: [targets[1]!.target] },
          ],
        },
      ],
      filters: [
        {
          id: randomUUID(),
          name: 'Where',
          kind: 'FILTER_KIND_TEXT',
          links: [{ chartId, filterId: filterIds[0] }],
        },
      ],
    },
  });
  await page.goto(`/dashboards/${dashboard.id}`);
  const chart = page.getByRole('region', { name: 'By status', exact: true }).getByRole('img');
  await page.getByRole('button', { name: /^Where: / }).click();
  await page.getByRole('combobox', { name: 'Values' }).click();
  await page.getByRole('option', { name: 'refunded' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(chart).toHaveAccessibleName(/with 1 categories/);
  await expectDrawn(chart, barColor);

  // Opened from the dashboard, it keeps the value, runs with it, and saves back.
  await page.getByRole('link', { name: 'By status', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Chart name' });
  await expect(name).toHaveValue('By status');
  const preview = page.getByRole('img', { name: /bar chart of orders by status/ });
  await expect(preview).toHaveAccessibleName(/with 1 categories/);
  const ran = page.waitForResponse((response) => response.url().endsWith('/RunDashboardChart'));
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  expect((await ran).ok()).toBe(true);
  await expect(preview).toHaveAccessibleName(/with 1 categories/);
  await name.fill('Orders by status');
  await page.getByRole('button', { name: 'Save to the dashboard' }).click();
  await expect(page).toHaveURL(`/dashboards/${dashboard.id}`);
  await expectDrawn(page.getByRole('region', { name: 'Orders by status', exact: true }).getByRole('img'), barColor);
});

test('a condition in the SQL becomes a filter above the chart, and is saved with it', async ({ page, data }) => {
  // Five tabs beside the SQL, on a small laptop.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/query/${data.connectionId}`);
  await page.getByRole('textbox', { name: 'SQL' }).fill(
    `WITH recent AS (SELECT * FROM orders WHERE region IN ('North', 'South')) SELECT region, sum(amount) AS total FROM recent WHERE amount > 0 GROUP BY region ORDER BY region`,
  );
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveText(['Chart', 'Connection', 'Visualization', 'Filters', 'Analyze']);
  const tops = await tabs.evaluateAll((all) => all.map((tab) => Math.round(tab.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'the tabs are on one row').toBe(1);

  await page.getByRole('tab', { name: 'Filters' }).click();
  await expect(page.getByRole('switch')).toHaveCount(2);
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
  const chips = page.getByRole('group', { name: 'Chart filters' });
  await expect(chips).toHaveCount(0);

  const card = page.getByRole('group', { name: 'region in the CTE recent' });
  await clickSwitch(page, 'Filter by region in the CTE recent');
  await card.getByRole('textbox', { name: 'Name' }).fill('Where');
  await expect(chips.getByRole('button')).toHaveText(['Where:North, South']);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Visualize', { exact: true }).click();
  const chart = page.getByRole('img', { name: /total by region/i });
  await expect(chart).toHaveAccessibleName(/with 2 categories/);

  await chips.getByRole('button', { name: /^Where: / }).click();
  const values = page.getByRole('combobox', { name: 'Values' });
  await values.press('Backspace');
  await values.press('Escape');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(chart).toHaveAccessibleName(/with 1 categories/);

  // Off, and the chart is as its SQL says. On again, and it's the filter it was.
  await clickSwitch(page, 'Filter by region in the CTE recent');
  await expect(chips).toHaveCount(0);
  await expect(chart).toHaveAccessibleName(/with 2 categories/);
  await clickSwitch(page, 'Filter by region in the CTE recent');
  await expect(chips.getByRole('button')).toHaveText(['Where:North, South']);

  await page.getByLabel('Chart name').fill('Filtered sales');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save chart' });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\//);
  await page.reload();
  await expect(chips.getByRole('button')).toHaveText(['Where:North, South']);
  await expect(chart).toHaveAccessibleName(/with 2 categories/);
});
