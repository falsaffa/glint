import { randomUUID } from 'node:crypto';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

/** The first of Glint's chart colors, which a chart has until someone chooses another. */
const firstColor = '#7a45e0';

/** A year of monthly revenue, from 1,000 in January 2026 to 1,550 in December. */
const sql = `SELECT ('2026-01-01'::date + make_interval(months => n))::date AS month, 1000 + 50 * n AS revenue
FROM generate_series(0, 11) AS months(n)`;

const compared = '1,550, up 3.3% from 1,500 the previous month.';
const history = 'From Jan 2026 to Dec 2026, it went from 1,000 to 1,550.';

test('a query becomes a number, compared with the month before and with its history, which fits any box', async ({
  page,
  request,
  data,
}) => {
  const name = `Revenue ${madeUpWord()}`;
  await page.goto(`/query/${data.connectionId}`);
  await page.getByRole('textbox', { name: 'SQL' }).fill(sql);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Visualize', { exact: true }).click();
  await expectDrawn(page.getByRole('img', { name: /line chart of revenue by month/ }), firstColor);

  // It keeps the line's column as its value, and its X as what puts the rows in order.
  await page.getByRole('tab', { name: 'Visualization' }).click();
  await page.getByRole('button', { name: /^Chart type: / }).click();
  await page.getByRole('radio', { name: 'Number' }).click();
  await expect(page.getByRole('figure', { name: '1,550.', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Compare with', exact: true }).click();
  await page.getByRole('combobox', { name: 'Compare with' }).click();
  await page.getByRole('option', { name: 'The previous value' }).click();
  const figure = page.getByRole('figure', { name: compared, exact: true });
  await expect(figure).toContainText('▲3.3% from 1,500 the previous month');

  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('switch', { name: 'Show a line of the values up to the latest' }).click();
  const withHistory = page.getByRole('figure', { name: `${compared} ${history}`, exact: true });
  await expectDrawn(withHistory.getByRole('img', { name: history }), firstColor);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save chart' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]+$/);
  await page.reload();
  await expectDrawn(withHistory.getByRole('img', { name: history }), firstColor);

  // On a dashboard, in a narrow box, and in the smallest there is.
  const id = /\/charts\/([0-9a-f-]+)$/.exec(page.url())![1]!;
  const { chart } = await call<{ chart: { config: string } }>(request, 'ChartService/GetChart', { id });
  const box = (title: string, place: object) => ({
    id: randomUUID(),
    title,
    connectionId: data.connectionId,
    sql,
    config: chart.config,
    place,
  });
  const { dashboard } = await call<{ dashboard: { id: string } }>(request, 'DashboardService/CreateDashboard', {
    folderId: data.folder.id,
    input: {
      name,
      charts: [
        box('Narrow', { column: 0, row: 0, width: 8, height: 10 }),
        box('Smallest', { column: 8, row: 0, width: 4, height: 4 }),
      ],
    },
  });
  await page.goto(`/dashboards/${dashboard.id}`);
  const narrow = page.getByRole('region', { name: 'Narrow', exact: true }).getByRole('figure');
  const line = narrow.getByRole('img', { name: history });
  await expectDrawn(line, firstColor);
  await expect(narrow).toContainText('▲3.3%');

  // Pointing at the line shows an earlier month. The tooltip is inside the chart.
  const { x, y, width, height } = (await line.boundingBox())!;
  await page.mouse.move(x + 5 + ((width - 10) * 2) / 11, y + height / 2);
  await expect(narrow.getByText('Mar 2026')).toBeVisible();
  await expect(narrow.getByText('1,100', { exact: true })).toBeVisible();

  // The number is never cut short, and nothing spills out of the box.
  for (const title of ['Narrow', 'Smallest']) {
    const shown = page.getByRole('region', { name: title, exact: true }).getByRole('figure');
    const number = shown.getByText('1,550', { exact: true });
    await expect(number).toBeVisible();
    const fits = await shown.evaluate((element) => {
      const [outer] = [element.getBoundingClientRect()];
      const inner = [...element.querySelectorAll('p')].find((item) => item.textContent === '1,550')!;
      const { left, right, top, bottom } = inner.getBoundingClientRect();
      return (
        inner.scrollWidth <= inner.clientWidth &&
        left >= outer.left &&
        right <= outer.right &&
        top >= outer.top &&
        bottom <= outer.bottom
      );
    });
    expect(fits, `the number should fit the box named ${title}`).toBe(true);
  }
});
