import type { Page } from '@playwright/test';

import { chooseFromMenu } from '../support/menu.ts';
import { barColor, expect, madeUpWord, test } from '../support/test.ts';

/** HTML that would leave a picture on the page, and run a script, if it were treated as HTML. */
const html = '<img src=x onerror="window.ranScript=true"><script>window.ranScript=true</script>';

/** Checks that none of it became part of the page. A blocked script would fail the test by itself. */
async function expectOnlyText(page: Page) {
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => 'ranScript' in window)).toBe(false);
}

test('HTML in names and descriptions shows as text', async ({ page, data }) => {
  const word = madeUpWord();
  // Names hold 100 characters, so theirs is shorter.
  const name = `${word} <img src=x onerror="window.ranScript=true">`;
  const chart = await data.chart(name, {
    sql: 'SELECT 1 AS total',
    config: { version: 1, type: 'table' },
  });
  const dashboard = await data.dashboard(name, {
    [name]: { sql: 'SELECT 1 AS total', config: { version: 1, type: 'table' } },
  });
  const folder = await data.subfolder(name);

  await page.goto(`/browse/${data.folder.id}`);
  await expect(page.getByRole('table').getByRole('link', { name })).toHaveCount(3);
  await expectOnlyText(page);

  await page.goto(`/browse/${folder.id}`);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expectOnlyText(page);

  await page.goto(`/dashboards/${dashboard.id}`);
  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(page.getByRole('region', { name }).getByRole('cell', { name: '1' })).toBeVisible();
  await expectOnlyText(page);

  // Search marks what matched, inside the name.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('combobox', { name: 'Search' }).fill(`${word} img`);
  const results = page.getByRole('listbox', { name: 'Results' }).getByRole('option');
  await expect(results).toHaveCount(3);
  await expect(results.first()).toContainText(name);
  await expect(results.first().locator('mark').first()).toBeVisible();
  await expectOnlyText(page);

  // The dialogs name what they're about.
  await page.goto(`/browse/${data.folder.id}`);
  const row = page.getByRole('row').filter({ has: page.locator(`a[href="/charts/${chart.id}"]`) });
  await chooseFromMenu(row.getByRole('button', { name: `Actions for ${name}` }), 'Delete');
  await expect(page.getByRole('dialog', { name: `Delete ${name}?` })).toBeVisible();
  await expectOnlyText(page);
});

test('HTML in a query’s results and errors shows as text', async ({ page, data }) => {
  await page.goto(`/query/${data.connectionId}`);
  const sql = page.getByRole('textbox', { name: 'SQL' });
  await sql.fill(`SELECT '${html}' AS "<b>column</b>", 5 AS total`);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Table', { exact: true }).click();
  await expect(page.getByRole('cell', { name: html })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '<b>column</b>' })).toBeVisible();
  await expectOnlyText(page);

  await sql.fill(`SELECT '${html}'::int`);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  // Newer Postgres says "for type integer". The sample database, on the oldest supported, doesn't.
  const error = (words: string) => page.getByText(`invalid input syntax for ${words}: "${html}"`);
  await expect(error('type integer').or(error('integer'))).toBeVisible();
  await expectOnlyText(page);
});

test('HTML in a chart’s config and data shows as text', async ({ page, data }) => {
  const sample = {
    sql: `SELECT '${html}' AS label, 5 AS total`,
    config: {
      version: 1,
      type: 'series',
      title: { text: html, subtitle: html },
      legend: { show: true },
      x: { column: 'label', label: html },
      series: [{ type: 'bar', column: 'total', name: html, color: barColor }],
    },
  };
  const chart = await data.chart('Chart', sample);
  await page.goto(`/charts/${chart.id}`);
  const drawn = page.getByRole('img', { name: /bar chart/ });
  await expect(drawn.locator('canvas')).toBeVisible();
  // The tooltip is the one part of a chart that isn't on the canvas.
  await drawn.hover();
  await expect(drawn.getByText(html).first()).toBeVisible();
  await expectOnlyText(page);
});

test('HTML in a table’s or matrix’s config and data shows as text', async ({ page, data }) => {
  const table = {
    sql: `SELECT '${html}' AS label`,
    config: { version: 1, type: 'table', columns: [{ column: 'label', heading: `${html} heading` }] },
  };
  const matrix = {
    sql: `SELECT '${html}' AS label, '${html} across' AS across, 5 AS total`,
    config: {
      version: 1,
      type: 'matrix',
      rows: { column: 'label' },
      columns: { column: 'across' },
      value: { column: 'total' },
    },
  };
  const dashboard = await data.dashboard('Tables', { Table: table, Matrix: matrix });
  await page.goto(`/dashboards/${dashboard.id}`);
  const first = page.getByRole('region', { name: 'Table' });
  await expect(first.getByRole('cell', { name: html, exact: true })).toBeVisible();
  await expect(first.getByRole('columnheader', { name: `${html} heading` })).toBeVisible();
  const second = page.getByRole('region', { name: 'Matrix' });
  await expect(second.getByRole('rowheader', { name: html, exact: true })).toBeVisible();
  await expect(second.getByRole('columnheader', { name: `${html} across` })).toBeVisible();
  await expectOnlyText(page);
});

test('HTML, unsafe links, and images in a dashboard’s text do nothing', async ({ page, data }) => {
  const markdown = [
    '# Notes',
    html,
    '[unsafe](javascript:window.ranScript=true)',
    '[also unsafe](data:text/html,hello)',
    '![A picture](https://elsewhere.example/picture.png)',
  ].join('\n\n');
  const dashboard = await data.dashboard('Text', {}, [markdown]);
  await page.goto(`/dashboards/${dashboard.id}`);
  const text = page.getByRole('group', { name: 'Notes' });
  await expect(text.getByRole('heading', { name: 'Notes' })).toBeVisible();
  await expect(text).toContainText(html);
  await expect(text).toContainText('unsafe');
  await expect(text.locator('img, script, iframe')).toHaveCount(0);
  // Only the picture's description is a link. Loading it would fail every test's check for other addresses.
  await expect(text.getByRole('link')).toHaveText(['A picture']);
  await expectOnlyText(page);
});
