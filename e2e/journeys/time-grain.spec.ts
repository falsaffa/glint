import { randomUUID } from 'node:crypto';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { clickHouseConnection } from '../support/clickhouse.ts';
import { mongoConnection } from '../support/mongodb.ts';
import { clickSwitch } from '../support/switches.ts';
import { barColor, expect, madeUpWord, samples, test } from '../support/test.ts';

// The sample's six orders are in three months, five weeks, and one quarter.
const byMonth = `SELECT date_trunc('month', ordered_at) AS month, sum(amount) AS total FROM orders
GROUP BY date_trunc('month', ordered_at) ORDER BY 1`;

test('a time grain in the SQL becomes a choice above the chart, and is saved with it', async ({ page, data }) => {
  await page.goto(`/query/${data.connectionId}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  await sql.fill(byMonth);

  await page.getByRole('tab', { name: 'Filters' }).click();
  const grain = 'Change the time grain of ordered_at in the main query';
  await expect(page.getByRole('switch')).toHaveCount(1);
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
  const card = page.getByRole('group', { name: 'Time grain of ordered_at in the main query' });
  await expect(card).toContainText('Time grain');
  await expect(card).toContainText('By month');
  const chips = page.getByRole('group', { name: 'Chart filters' });
  await expect(chips).toHaveCount(0);

  await clickSwitch(page, grain);
  await expect(card.getByRole('textbox', { name: 'Name' })).toHaveValue('Group by');
  await expect(chips.getByRole('button')).toHaveText(['Group by:Month']);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  // Each row of the table starts with its day, week, month, or quarter.
  const periods = page.getByText(/^2026-\d\d-\d\d 00:00:00\+00$/);
  await expect(periods).toHaveCount(3);

  // Another unit runs the chart again, and the SQL stays as written.
  const choose = async (unit: string) => {
    await chips.getByRole('button', { name: /^Group by: / }).click();
    await page.getByRole('group', { name: 'Group time by' }).getByRole('button', { name: unit, exact: true }).click();
  };
  await choose('Week');
  await expect(chips.getByRole('button', { name: /^Group by: / })).toHaveText('Group by:Week');
  await expect(periods).toHaveCount(5);
  await choose('Quarter');
  await expect(periods).toHaveText(['2026-01-01 00:00:00+00']);
  await choose('Day');
  await expect(periods).toHaveCount(6);
  // Each order was made at ten o'clock, which a day doesn't say.
  const times = page.getByText(/^2026-\d\d-\d\d 10:00:00\+00$/);
  await expect(times).toHaveCount(0);
  await choose('Hour');
  await expect(times).toHaveCount(6);
  await expect(periods).toHaveCount(0);
  await choose('Second');
  await expect(chips.getByRole('button', { name: /^Group by: / })).toHaveText('Group by:Second');
  await expect(times).toHaveCount(6);
  await expect(sql).toContainText("GROUP BY date_trunc('month', ordered_at)");

  // The chart's own comes back.
  await page.getByRole('button', { name: 'Use the chart’s own time grain for Group by' }).click();
  await expect(chips.getByRole('button')).toHaveText(['Group by:Month']);
  await expect(periods).toHaveCount(3);

  // Saved with the chart, and a choice is kept in the address, for a link.
  await page.getByLabel('Chart name').fill('Sales over time');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('dialog', { name: 'Save chart' }).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\//);
  await choose('Week');
  await expect(periods).toHaveCount(5);
  await expect(page).toHaveURL(/f\.[0-9a-f-]+=by-week/);
  // A choice isn't a change to the chart.
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();

  await page.reload();
  await expect(chips.getByRole('button', { name: /^Group by: / })).toHaveText('Group by:Week');
  // A saved chart opens as its chart.
  await page.getByText('Table', { exact: true }).click();
  await expect(periods).toHaveCount(5);
  await expect(sql).toContainText("GROUP BY date_trunc('month', ordered_at)");
});

test('a time grain in ClickHouse’s SQL, written as a function, changes to every other unit', async ({ page, request }) => {
  await page.goto(`/query/${await clickHouseConnection(request, `Shop events ${madeUpWord()}`)}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  await sql.fill('SELECT toStartOfMonth(ordered_at) AS month, count() AS orders FROM orders GROUP BY month ORDER BY month');
  await page.getByRole('tab', { name: 'Filters' }).click();
  await clickSwitch(page, 'Change the time grain of ordered_at in the main query');
  const chip = page.getByRole('group', { name: 'Chart filters' }).getByRole('button', { name: /^Group by: / });
  await expect(chip).toHaveText('Group by:Month');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  // The orders are an hour apart, from January 1 to 9, which are in two weeks.
  const periods = page.getByText(/^202\d-\d\d-\d\d( 00:00:00.*)?$/);
  await expect(periods).toHaveCount(1);
  for (const [unit, count] of [['Week', 2], ['Day', 9], ['Year', 1]] as const) {
    await chip.click();
    await page.getByRole('group', { name: 'Group time by' }).getByRole('button', { name: unit, exact: true }).click();
    await expect(chip).toHaveText(`Group by:${unit}`);
    await expect(periods).toHaveCount(count);
  }
  await expect(sql).toContainText('toStartOfMonth(ordered_at)');
});

test('SQL that groups dates offers nothing finer than a day', async ({ page, data }) => {
  await page.goto(`/query/${data.connectionId}`);
  await page.getByRole('textbox', { name: 'SQL' }).fill("SELECT date_trunc('month', ordered_at)::date AS month, count(*) FROM orders GROUP BY 1");
  await page.getByRole('tab', { name: 'Filters' }).click();
  await clickSwitch(page, 'Change the time grain of ordered_at in the main query');
  await page.getByRole('group', { name: 'Chart filters' }).getByRole('button', { name: 'Group by: Month' }).click();
  await expect(page.getByRole('group', { name: 'Group time by' }).getByRole('button')).toHaveText(['Day', 'Week', 'Month', 'Quarter', 'Year']);
});

test('a dashboard filter changes the time grain of the charts linked to it, and only those', async ({ page, data, request }) => {
  const { targets } = await call<{ targets: { target: string; kind: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql: byMonth,
  });
  const grain = targets.find(({ kind }) => kind === 'FILTER_KIND_TIME_GRAIN')!;
  const chart = (title: string, column: number) => ({
    id: randomUUID(),
    title,
    connectionId: data.connectionId,
    sql: byMonth,
    config: JSON.stringify({ ...samples.bars.config, x: { column: 'month' } }),
    place: { column, row: 0, width: 16, height: 12 },
    filters: [{ id: randomUUID(), name: 'Group by', kind: 'FILTER_KIND_TIME_GRAIN', targets: [grain.target] }],
  });
  const linked = chart('Linked', 0);
  const other = chart('Not linked', 16);
  const { dashboard } = await call<{ dashboard: { id: string } }>(request, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: {
      name: 'Sales over time',
      charts: [linked, other],
      filters: [
        {
          id: randomUUID(),
          name: 'Every',
          kind: 'FILTER_KIND_TIME_GRAIN',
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
  await expect(linkedChart).toHaveAccessibleName(/with 3 categories/);

  await page.getByRole('button', { name: /^Every: / }).click();
  await page.getByRole('group', { name: 'Group time by' }).getByRole('button', { name: 'Week', exact: true }).click();
  await expect(linkedChart).toHaveAccessibleName(/with 5 categories/);
  await expectDrawn(linkedChart, barColor);
  await expect(otherChart).toHaveAccessibleName(/with 3 categories/);

  // The choice is in the address, so a link shows the same.
  await expect(page).toHaveURL(/f\.[0-9a-f-]+=by-week/);
  await page.reload();
  await expect(linkedChart).toHaveAccessibleName(/with 5 categories/);
  await expect(otherChart).toHaveAccessibleName(/with 3 categories/);
});

test('a MongoDB $dateTrunc becomes a time grain above the chart', async ({ page, request }) => {
  await page.goto(`/query/${await mongoConnection(request)}`);
  const query = page.getByRole('textbox', { name: 'Query' });
  // The sample's orders are placed in every month of 2026.
  await query.fill(`{"collection": "orders", "pipeline": [
  {"$group": {"_id": {"$dateTrunc": {"date": "$placed_at", "unit": "month"}}, "orders": {"$sum": 1}}},
  {"$sort": {"_id": 1}},
  {"$project": {"_id": 0, "month": "$_id", "orders": 1}}
]}`);
  await page.getByRole('tab', { name: 'Filters' }).click();
  await clickSwitch(page, 'Change the time grain of placed_at in the $group of stage 1');
  const chips = page.getByRole('group', { name: 'Chart filters' });
  await expect(chips.getByRole('button')).toHaveText(['Group by:Month']);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Table', { exact: true }).click();
  const periods = page.getByText(/^2026-\d\d-01T00:00:00Z$/);
  await expect(periods).toHaveCount(12);

  await chips.getByRole('button', { name: /^Group by: / }).click();
  await page.getByRole('group', { name: 'Group time by' }).getByRole('button', { name: 'Quarter', exact: true }).click();
  await expect(periods).toHaveText(['2026-01-01T00:00:00Z', '2026-04-01T00:00:00Z', '2026-07-01T00:00:00Z', '2026-10-01T00:00:00Z']);
  // The query stays as written.
  await expect(query).toContainText('"unit": "month"');
});
