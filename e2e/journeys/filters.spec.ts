import { randomUUID } from 'node:crypto';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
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
