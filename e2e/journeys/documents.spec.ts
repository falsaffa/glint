import { randomUUID } from 'node:crypto';

import type { APIRequestContext, Page } from '@playwright/test';

import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { admin, viewer } from '../support/settings.ts';
import { barColor, expect, lineColor, madeUpWord, samples, test, type Data } from '../support/test.ts';

type Sample = (typeof samples)[keyof typeof samples];

const regionsSQL = `SELECT region, amount FROM orders WHERE region IN ('North', 'South', 'East', 'West') ORDER BY id`;

/** A chart for a document, as the API takes it. */
const chart = (data: Data, title: string, { sql, config }: Sample, more: object = {}) => ({
  title,
  connectionId: data.connectionId,
  sql,
  config: JSON.stringify(config),
  ...more,
});

const text = (markdown: string) => ({ text: { markdown } });
const row = (...charts: object[]) => ({
  row: { height: 360, split: 6, figures: charts.map((c) => ({ chart: c })) },
});

/** Makes a document in the test's folder through the API. */
async function makeDocument(request: APIRequestContext, data: Data, name: string, input: object) {
  const { document } = await call<{ document: { id: string } }>(request, 'DocumentService/CreateDocument', {
    folderId: data.folder.id,
    input: { name, ...input },
  });
  return { id: document.id, name };
}

/** Counts the charts a page asks the server to run. */
function countRuns(page: Page) {
  const ran: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/glint.v1.DocumentService/RunDocumentChart')) {
      ran.push((request.postDataJSON() as { chartId: string }).chartId);
    }
  });
  return ran;
}

test('a document reads as written, and each chart shows the slice of the data its values fix', async ({
  page,
  data,
  request,
}) => {
  const { targets } = await call<{ targets: { target: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql: regionsSQL,
  });
  const regionFilter = { id: randomUUID(), name: 'Region', kind: 'FILTER_KIND_TEXT', targets: [targets[0]!.target] };
  const saved = await data.chart('Sales by region', samples.bars);
  const document = await makeDocument(request, data, 'Why the North sold most', {
    description: 'The North sold more than anywhere else this quarter.',
    blocks: [
      text('# What happened\n\nSales in the North were **twice** the others.'),
      row(
        chart(data, 'North’s orders', { sql: regionsSQL, config: samples.table.config }, {
          filters: [regionFilter],
          fixedValues: [{ filterId: regionFilter.id, value: { text: { values: ['North'] } } }],
          caption: 'Only the **North**.',
        }),
        chart(data, 'By month', samples.line),
      ),
      { link: { kind: 'LINK_KIND_CHART', targetId: saved.id } },
    ],
  });

  await page.goto(`/documents/${document.id}`);
  await expect(page.getByRole('heading', { name: 'Why the North sold most', level: 2 })).toBeVisible();
  await expect(page.getByText('The North sold more than anywhere else this quarter.')).toBeVisible();
  await expect(page.getByText(`By ${admin.name} · Last changed`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What happened', level: 3 })).toBeVisible();
  await expect(page.getByText('twice')).toHaveJSProperty('tagName', 'STRONG');

  // The fixed value is in words above the chart, and the chart shows only its rows. Readers can't change it.
  const north = page.getByRole('figure', { name: 'North’s orders' });
  await expect(north.getByText('Region: North')).toBeVisible();
  await expect(north.getByRole('cell', { name: 'North' })).toHaveCount(2);
  await expect(north.getByRole('cell', { name: 'West' })).toHaveCount(0);
  await expect(north.locator('figcaption strong')).toHaveText('North');
  await expect(page.getByRole('button', { name: /Region/ })).toHaveCount(0);
  await expectDrawn(page.getByRole('figure', { name: 'By month' }).getByRole('img'), lineColor);

  // Two charts share their row, side by side, until the window is narrow.
  const left = (await north.boundingBox())!;
  const right = (await page.getByRole('figure', { name: 'By month' }).boundingBox())!;
  expect(right.x).toBeGreaterThan(left.x + left.width - 1);
  expect(Math.abs(right.y - left.y)).toBeLessThan(2);
  await page.setViewportSize({ width: 600, height: 900 });
  await expect
    .poll(async () => (await page.getByRole('figure', { name: 'By month' }).boundingBox())!.y)
    .toBeGreaterThan((await north.boundingBox())!.y + 300);

  // A link card shows a picture of the chart's type, never its data, and opens it.
  const card = page.getByRole('link', { name: /Sales by region/ });
  await expect(card.getByTestId('picture-series')).toBeVisible();
  await expect(card.getByText(`In ${data.folder.name}`)).toBeVisible();
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/charts/${saved.id}`));
});

test('charts run as they come near the screen, and not before', async ({ page, data, request }) => {
  const filler = Array.from({ length: 30 }, (_, i) => text(`Paragraph ${i + 1}. ${'Some words to read. '.repeat(20)}`));
  const document = await makeDocument(request, data, 'A long read', {
    blocks: [row(chart(data, 'At the top', samples.bars)), ...filler, row(chart(data, 'At the bottom', samples.line))],
  });
  const ran = countRuns(page);
  await page.goto(`/documents/${document.id}`);
  await expectDrawn(page.getByRole('figure', { name: 'At the top' }).getByRole('img'), barColor);
  expect(ran).toHaveLength(1);

  await page.getByRole('figure', { name: 'At the bottom' }).scrollIntoViewIfNeeded();
  await expectDrawn(page.getByRole('figure', { name: 'At the bottom' }).getByRole('img'), lineColor);
  expect(ran).toHaveLength(2);
});

test('a document is made from New, and found in Browse, bookmarks, and Recently opened', async ({ page, data }) => {
  const name = madeUpWord();
  await page.goto(`/browse/${data.folder.id}`);
  await page.getByRole('button', { name: 'New document' }).click();
  const dialog = page.getByRole('dialog', { name: 'New document' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('button', { name: 'Create document' }).click();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await expect(page.getByText('This document is empty.')).toBeVisible();

  const bookmark = page.getByRole('button', { name: `Bookmark ${name}` });
  await bookmark.click();
  await expect(bookmark).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: `Back to ${data.folder.name}` }).click();
  const browseRow = page.getByRole('row', { name: new RegExp(name) });
  await expect(browseRow.getByText('Document', { exact: true })).toBeVisible();

  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Bookmarks' }).getByRole('link', { name })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Recently opened' }).getByRole('link', { name })).toBeVisible();

  // New in the header puts it beside the document open now.
  await page.getByRole('region', { name: 'Bookmarks' }).getByRole('link', { name }).click();
  await chooseFromMenu(page.getByRole('button', { name: 'New', exact: true }), 'Document');
  const another = page.getByRole('dialog', { name: 'New document' });
  await expect(another.getByRole('button', { name: new RegExp(`^Location: .*${data.folder.name}`) })).toBeVisible();
  await another.getByRole('button', { name: 'Cancel' }).click();
});

test('a document is renamed and deleted from Browse, which says what goes with it', async ({ page, data, request }) => {
  await makeDocument(request, data, 'Refunds in December', {
    blocks: [row(chart(data, 'Refunds', samples.bars), chart(data, 'Orders', samples.line))],
  });
  await page.goto(`/browse/${data.folder.id}`);
  await chooseFromMenu(page.getByRole('button', { name: 'Actions for Refunds in December' }), 'Rename');
  const rename = page.getByRole('dialog');
  await rename.getByRole('textbox').fill('Refunds over the holidays');
  await rename.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByRole('link', { name: 'Refunds over the holidays' })).toBeVisible();

  await chooseFromMenu(page.getByRole('button', { name: 'Actions for Refunds over the holidays' }), 'Delete');
  const deleting = page.getByRole('dialog', { name: 'Delete Refunds over the holidays?' });
  await expect(deleting.getByText('Deleting a document deletes its text and its 2 charts too')).toBeVisible();
  await deleting.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('This folder is empty.')).toBeVisible();
});

test('a document shared on its own opens from Shared with me, and its charts run for a Viewer', async ({
  page,
  data,
  request,
  viewerPage,
}) => {
  const name = madeUpWord();
  const secret = madeUpWord();
  const document = await makeDocument(request, data, name, {
    blocks: [row(chart(data, 'By region', { ...samples.bars, sql: `${samples.bars.sql} /* ${secret} */` }))],
  });
  await page.goto(`/documents/${document.id}`);
  await page.getByRole('button', { name: 'Share…' }).click();
  const sharing = page.getByRole('dialog', { name: `Share ${name}` });
  await sharing.getByRole('combobox', { name: 'Add people or groups' }).fill('vera');
  await page.getByRole('option', { name: viewer.name }).click();
  await sharing.getByRole('button', { name: 'Add', exact: true }).click();
  await sharing.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Document shared')).toBeVisible();

  const replies: string[] = [];
  viewerPage.on('response', async (response) => {
    if (response.url().includes('/glint.v1.')) {
      replies.push(await response.text().catch(() => ''));
    }
  });
  await viewerPage.goto('/browse/shared');
  await viewerPage.getByRole('table', { name: 'Shared with me' }).getByRole('link', { name }).click();
  await expectDrawn(viewerPage.getByRole('figure', { name: 'By region' }).getByRole('img'), barColor);
  await expect(viewerPage.getByRole('link', { name: 'Back to Shared with me' })).toBeVisible();
  // The Viewer role never receives SQL.
  expect(replies.join('\n')).not.toContain(secret);
});
