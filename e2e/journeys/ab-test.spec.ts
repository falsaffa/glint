import { randomUUID } from 'node:crypto';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { barColor, expect, madeUpWord, test } from '../support/test.ts';

/** The first of Glint's chart colors, which the first variant has until someone chooses another. */
const firstColor = '#7a45e0';

/** A test of two new checkouts, on phones and laptops. One page is higher on laptops, and it's too soon to tell on phones. */
const sql = `SELECT variant, sum(visited)::int AS visited, sum(added)::int AS added, sum(paid)::int AS paid
FROM (VALUES
  ('One page', 'Laptop', 5000, 1900, 640), ('One page', 'Phone', 1184, 389, 139),
  ('Control', 'Laptop', 5000, 1750, 510), ('Control', 'Phone', 1210, 424, 142),
  ('Express pay', 'Laptop', 5000, 1770, 550), ('Express pay', 'Phone', 1235, 437, 144)
) AS counts (variant, device, visited, added, paid)
WHERE device IN ('Laptop', 'Phone')
GROUP BY variant ORDER BY -ascii(variant)`;

const config = {
  version: 1,
  type: 'ab-test',
  groups: { column: 'variant', colors: { 'One page': barColor } },
  steps: [{ column: 'visited' }, { column: 'added' }, { column: 'paid' }],
};

test('a query becomes an A/B test, which is set, saved, and opened again', async ({ page, data }) => {
  const name = `Checkout ${madeUpWord()}`;
  await page.goto(`/query/${data.connectionId}`);
  await page.getByRole('textbox', { name: 'SQL' }).fill(sql);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Visualize', { exact: true }).click();
  await page.getByRole('tab', { name: 'Visualization' }).click();
  await page.getByRole('button', { name: /^Chart type: / }).click();
  await page.getByRole('radio', { name: 'A/B test' }).click();

  // It finds the groups, steps, and control by itself, though control is the last row.
  const chart = page.getByRole('figure', { name: 'An A/B test of 3 groups.' });
  await expectDrawn(chart.getByRole('img', { name: 'Bars of how many in each group reached each step: added, paid.' }), firstColor);
  const results = chart.getByRole('button');
  await expect(results).toHaveText([
    /^\+20% is significant$/,
    /^\+6% isn’t significant yet[\d,]+ more users each$/,
  ]);
  await expect(chart.getByText('10.5%')).toBeVisible();

  // The rest is in a tooltip.
  await results.first().hover();
  const details = page.getByRole('tooltip');
  await expect(details).toContainText('Control10.5% of 6,210');
  await expect(details).toContainText('95%, two-sided');
  await page.mouse.move(0, 0);

  // Another goal, a stricter test, and another kind of test each change the results.
  const choose = async (field: string, option: string) => {
    await page.getByRole('combobox', { name: field, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  await choose('Goal', 'added');
  await expect(results.first()).toHaveText('+6% is significant');
  await choose('Goal', 'paid');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await choose('Confidence', '99%');
  await choose('What to show', 'Not lower, within a margin');
  await expect(page.getByText('This kind of test needs a margin, in points.').first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Margin, in points' }).fill('1');
  await expect(results.first()).toHaveText('Not lower by 1+ points');

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save chart' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]+$/);
  await page.reload();
  await expectDrawn(chart.getByRole('img', { name: /^Bars of/ }), firstColor);
  await expect(results.first()).toHaveText('Not lower by 1+ points');
  await results.first().hover();
  await expect(details).toContainText('99%, one-sided');
});

test('an A/B test on a dashboard fits its box, and follows a filter', async ({ page, data, request }) => {
  const { targets } = await call<{ targets: { target: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql,
  });
  const chart = (title: string, layout: string, column: number, width: number, height: number) => ({
    id: randomUUID(),
    title,
    connectionId: data.connectionId,
    sql,
    config: JSON.stringify({ ...config, layout }),
    place: { column, row: 0, width, height },
    filters: [{ id: randomUUID(), name: 'Device', kind: 'FILTER_KIND_TEXT', targets: [targets[0]!.target] }],
  });
  const charts = [
    chart('Large', 'steps', 0, 14, 11),
    chart('Small', 'steps', 14, 18, 5),
    { ...chart('Small funnels', 'funnels', 14, 18, 5), place: { column: 14, row: 5, width: 18, height: 5 } },
  ];
  const { dashboard } = await call<{ dashboard: { id: string } }>(request, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: {
      name: 'Checkout test',
      charts,
      filters: [
        {
          id: randomUUID(),
          name: 'Where',
          kind: 'FILTER_KIND_TEXT',
          links: charts.map(({ id, filters }) => ({ chartId: id, filterId: filters[0]!.id })),
        },
      ],
    },
  });

  await page.goto(`/dashboards/${dashboard.id}`);
  const box = (title: string) => page.getByRole('region', { name: title, exact: true });
  await expectDrawn(box('Large').getByRole('img', { name: /^Bars of/ }), barColor);
  // Small boxes have only the rates and results, all of which show without scrolling.
  for (const title of ['Small', 'Small funnels']) {
    const small = box(title).getByRole('figure');
    await expect(small.getByRole('button')).toHaveText([/^\+20% is significant$/, /^\+6% isn’t significant yet/]);
    await expect(small.locator('canvas')).toHaveCount(0);
    const { height, content } = await small.evaluate((element) => ({
      height: element.clientHeight,
      content: element.scrollHeight,
    }));
    expect(content).toBeLessThanOrEqual(height);
  }

  await page.getByRole('button', { name: /^Where: / }).click();
  const values = page.getByRole('combobox', { name: 'Values' });
  await values.fill('Phone');
  await values.press('Enter');
  // Closes the list of values, which covers Apply. The value stays.
  await values.press('Escape');
  await page.getByRole('button', { name: 'Apply' }).click();
  for (const title of ['Large', 'Small', 'Small funnels']) {
    await expect(box(title).getByText('11.7%').first()).toBeVisible();
    await expect(box(title).getByRole('figure').getByRole('button').first()).toHaveText(/^\+0\.04% isn’t significant yet/);
  }
});
