import { expectDrawn } from '../support/chart.ts';
import { clickSwitch } from '../support/switches.ts';
import { barColor, expect, madeUpWord, test } from '../support/test.ts';

/** The first of Glint's chart colors, which a chart has until someone chooses another. */
const firstColor = '#7a45e0';

/** 18,000 rows, 3,000 for each of the 6 orders: more than the 10,000 that Glint loads. */
const manyRows = `SELECT amount FROM orders CROSS JOIN generate_series(1, 3000)
WHERE region IN ('North', 'South', 'East', 'West')`;

test('a column of numbers becomes a distribution, with lines only once they are turned on', async ({ page, data }) => {
  const name = `Amounts ${madeUpWord()}`;
  await page.goto(`/query/${data.connectionId}`);
  await page.getByRole('textbox', { name: 'SQL' }).fill('SELECT amount FROM orders CROSS JOIN generate_series(1, 10)');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Visualize', { exact: true }).click();
  const chart = page.getByRole('img', { name: /^A distribution of 60 values of amount from 75 to 210/ });
  await expectDrawn(chart, firstColor);
  await expect(chart).not.toHaveAccessibleName(/Median/);

  await page.getByRole('tab', { name: 'Visualization' }).click();
  await page.getByRole('button', { name: 'Lines', exact: true }).click();
  await page.getByRole('switch', { name: 'Median' }).click();
  // Half are at or below 135: midway between 120 and 150.
  await expect(chart).toHaveAccessibleName(/Median 135\./);
  const percentiles = page.getByRole('combobox', { name: 'Percentiles' });
  await percentiles.fill('90');
  await percentiles.press('Enter');
  await expect(chart).toHaveAccessibleName(/Median 135\. 90% are at or below 210\./);

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Save chart' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/charts\/[0-9a-f-]+$/);
  await page.reload();
  await expectDrawn(chart, firstColor);
  await expect(chart).toHaveAccessibleName(/Median 135\./);
});

test('a result with too many rows is counted in the SQL, where it shows, and its filter still works', async ({ page, data }) => {
  const ran: string[] = [];
  page.on('request', (sent) => {
    if (sent.url().endsWith('/RunQuery')) {
      ran.push((sent.postDataJSON() as { query: string }).query);
    }
  });
  await page.goto(`/query/${data.connectionId}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  await sql.fill(manyRows);
  await page.getByRole('tab', { name: 'Filters' }).click();
  await clickSwitch(page, 'Filter by region in the main query');
  await expect(page.getByRole('button', { name: /^Region: / })).toBeVisible();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Visualize', { exact: true }).click();
  await expect(page.getByRole('img', { name: /^A distribution of 10,000 values of amount/ })).toBeVisible();
  await expect(page.getByText('This shows only the first 10,000 rows')).toBeVisible();
  expect(ran).toEqual([manyRows]);

  await page.getByRole('button', { name: 'Count in the SQL' }).click();
  const all = page.getByRole('img', { name: /^A distribution of 18,000 values of amount from 75 to 210/ });
  await expectDrawn(all, firstColor);
  await expect(page.getByText(/This shows only the first/)).toBeHidden();
  // What ran is what the editor shows.
  await expect(sql).toContainText('SELECT amount, count(*) AS count');
  expect(ran).toHaveLength(2);
  expect((await sql.innerText()).replace(/\s+/g, ' ').trim()).toBe(ran[1]!.replace(/\s+/g, ' ').trim());

  await page.getByRole('button', { name: /^Region: / }).click();
  const values = page.getByRole('combobox', { name: 'Values' });
  await values.fill('North');
  await values.press('Enter');
  // Closes the list of values, which covers Apply. The value stays.
  await values.press('Escape');
  await page.getByRole('button', { name: 'Apply' }).click();
  // The North has two orders, 3,000 times each.
  await expect(page.getByRole('img', { name: /^A distribution of 6,000 values of amount from 120 to 180/ })).toBeVisible();

  // One undo brings back the SQL as it was.
  await sql.press('ControlOrMeta+z');
  await expect(sql).not.toContainText('count(*)');
  expect((await sql.innerText()).replace(/\s+/g, ' ').trim()).toBe(manyRows.replace(/\s+/g, ' '));
  // The chart follows: it counts the rows again, of which the North's are few enough to load.
  await page.getByRole('tab', { name: 'Visualization' }).click();
  const countColumn = page.getByRole('combobox', { name: 'Count column' });
  await expect(countColumn).toHaveValue('count');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(countColumn).toHaveValue('');
  await expect(page.getByText("This chart can't be drawn")).toBeHidden();
  await expect(page.getByRole('img', { name: /^A distribution of 6,000 values of amount from 120 to 180/ })).toBeVisible();
  expect(ran.at(-1)).toBe(manyRows);
});

test('the reason a chart can’t be drawn can be read, above the last one that worked', async ({ page, data }) => {
  await page.goto(`/query/${data.connectionId}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  const run = page.getByRole('button', { name: 'Run', exact: true });
  await sql.fill(manyRows);
  await run.click();
  await page.getByText('Visualize', { exact: true }).click();
  await page.getByRole('button', { name: 'Count in the SQL' }).click();
  await expect(page.getByRole('img', { name: /^A distribution of 18,000 values/ })).toBeVisible();
  await sql.fill('SELECT amount FROM orders');
  await run.click();
  // All of it is on the screen: the chart below once squeezed it to its title.
  const problem = page.getByRole('alert', { name: "This chart can't be drawn" });
  await expect(problem.getByText('To count each row as one, clear the count column.')).toBeInViewport({ ratio: 1 });
});

test('a dashboard says when a distribution is only of the first rows', async ({ page, data }) => {
  const config = { version: 1, type: 'distribution', values: { column: 'amount' }, color: barColor };
  const counted = { ...config, counts: { column: 'count' } };
  const dashboard = await data.dashboard('Amounts', {
    'All of them': { sql: `SELECT amount, count(*) FROM (${manyRows}) q GROUP BY amount`, config: counted },
    'Cut off': { sql: manyRows, config },
  });
  await page.goto(`/dashboards/${dashboard.id}`);
  const all = page.getByRole('region', { name: 'All of them', exact: true });
  await expectDrawn(all.getByRole('img', { name: /^A distribution of 18,000 values/ }), barColor);
  await expect(all.getByText(/This shows only/)).toBeHidden();
  const cutOff = page.getByRole('region', { name: 'Cut off', exact: true });
  await expectDrawn(cutOff.getByRole('img', { name: /^A distribution of 10,000 values/ }), barColor);
  await expect(cutOff.getByText(/This shows only the first 10,000 rows\./)).toBeVisible();
  // The SQL isn't there to be seen, so there's no offer to change it.
  await expect(cutOff.getByRole('button', { name: 'Count in the SQL' })).toBeHidden();
});
