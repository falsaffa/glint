import { randomUUID } from 'node:crypto';

import type { APIRequestContext, Locator, Page } from '@playwright/test';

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

  // A linked chart shows whole, marked as linked, and its title opens it.
  const linked = page.getByRole('figure', { name: 'Sales by region' });
  await expect(linked.getByText('Linked', { exact: true })).toBeVisible();
  await expectDrawn(linked.getByRole('img'), barColor);
  await linked.getByRole('link', { name: 'Sales by region' }).click();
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
  // It opens ready to write, with nothing in it yet.
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(name);
  await expect(page.getByRole('textbox', { name: 'Document text' })).toBeFocused();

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

/** A document's blocks as the server has them. */
async function blocksOf(request: APIRequestContext, id: string) {
  const { document } = await call<{
    document: { version: string; blocks: { id: string; text?: { markdown: string }; row?: Row; link?: object }[] };
  }>(request, 'DocumentService/GetDocument', { id });
  return document;
}
type Row = { figures: { chart: { id: string; title: string } }[] };

/** Starts writing the open document, once the editor has loaded. */
async function edit(page: Page) {
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toBeVisible();
}

/** Where each of these is on the page. */
const placesOf = (locators: Locator[]) => Promise.all(locators.map(async (l) => (await l.boundingBox())!));

test('a document is written where it reads, nothing moving, and keeps what was written as Markdown', async ({
  page,
  data,
  request,
}) => {
  const table = '| Day | Refunds |\n| --- | ------- |\n| 14  | 40      |';
  const document = await makeDocument(request, data, 'Refunds in December', {
    description: 'Why they rose.',
    blocks: [
      text(`# What happened\n\nRefunds rose on **December 14**.\n\n- [x] Checked the orders\n\n> It was the sale.\n\n${table}`),
      row(chart(data, 'By month', samples.line)),
    ],
  });
  await page.goto(`/documents/${document.id}`);
  await expectDrawn(page.getByRole('figure', { name: 'By month' }).getByRole('img'), lineColor);
  const watched = [
    page.getByText('What happened', { exact: true }),
    page.getByText('Refunds rose on'),
    page.locator('li', { hasText: 'Checked the orders' }),
    page.getByText('It was the sale.'),
    page.getByRole('cell', { name: '40' }),
    page.getByRole('figure', { name: 'By month' }),
    page.getByText('Why they rose.'),
  ];
  const reading = await placesOf(watched);
  const title = (await page.getByRole('heading', { name: 'Refunds in December' }).boundingBox())!;

  await edit(page);
  const body = page.getByRole('textbox', { name: 'Document text' });
  // Editing looks like reading: the same type, sizes, and spacing, with nothing moving.
  const editing = await placesOf([...watched.slice(0, 6), page.getByRole('textbox', { name: 'Description' })]);
  editing.forEach((box, i) => {
    expect(Math.abs(box.x - reading[i]!.x), `left of ${i}`).toBeLessThan(1);
    expect(Math.abs(box.y - reading[i]!.y), `top of ${i}`).toBeLessThan(1);
    expect(Math.abs(box.height - reading[i]!.height), `height of ${i}`).toBeLessThan(1);
  });
  const titleBox = (await page.getByRole('textbox', { name: 'Title' }).boundingBox())!;
  expect(Math.abs(titleBox.x - title.x)).toBeLessThan(1);
  expect(Math.abs(titleBox.y - title.y)).toBeLessThan(1);
  expect(Math.abs(titleBox.height - title.height)).toBeLessThan(1);

  // Markdown works for those who type it, and the toolbar for those who don't.
  await page.getByText('Refunds rose on').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Why');
  await page.keyboard.press('Enter');
  await page.keyboard.type('The sale ran **all day**');
  await page.getByText('The sale ran').dblclick({ position: { x: 40, y: 8 } });
  await page.getByRole('button', { name: 'Italic' }).click();
  await expect(body.locator('em')).toHaveText('sale');
  await expect(body.locator('h4', { hasText: 'Why' })).toBeVisible();

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(body).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Why', level: 4 })).toBeVisible();
  const saved = await blocksOf(request, document.id);
  expect(saved.blocks[0]!.text!.markdown).toBe(
    `# What happened\n\nRefunds rose on **December 14**.\n\n## Why\n\nThe *sale* ran **all day**\n\n- [x] Checked the orders\n\n> It was the sale.\n\n${table}`,
  );
  expect(saved.blocks[1]!.row!.figures[0]!.chart.title).toBe('By month');
});

/** Pastes into what has the keyboard, as copying from another app does. */
async function paste(page: Page, data: Record<string, string>) {
  await page.evaluate((data) => {
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(data)) {
      transfer.setData(type, value);
    }
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, data);
}

test('pasted Markdown keeps what Markdown holds, and pasted HTML only that', async ({ page, data, request }) => {
  const document = await makeDocument(request, data, 'Pasted', { blocks: [text('Start')] });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  await page.getByText('Start', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await paste(page, { 'text/plain': '## From a chat\n\n- **One**\n- [Two](https://example.com)' });
  // Out of the list.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  // From another app, colors and fonts go, and what Markdown holds stays.
  await paste(page, {
    'text/plain': 'Red and big',
    'text/html': '<p><span style="color: red; font-size: 40px">Red</span> and <u>big</u> <em>words</em></p>',
  });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  const saved = await blocksOf(request, document.id);
  expect(saved.blocks[0]!.text!.markdown).toBe(
    'Start\n\n## From a chat\n\n- **One**\n- [Two](https://example.com)\n\nRed and big *words*',
  );
});

test('rows and link cards are put in, moved, copied, and taken out with the keyboard alone, and undone until Save', async ({
  page,
  data,
  request,
}) => {
  const name = `Sales in ${madeUpWord()}`;
  const linked = await data.chart(name, samples.bars);
  const document = await makeDocument(request, data, 'Blocks', {
    blocks: [text('First'), row(chart(data, 'By month', samples.line)), text('Last')],
  });
  await page.goto(`/documents/${document.id}`);
  await edit(page);

  // A slash on an empty line opens the Insert menu there.
  await page.getByText('Last', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await expect(page.getByRole('menuitem', { name: 'Link to a chart, dashboard, or document…' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Link to a chart, dashboard, or document' });
  await dialog.getByRole('textbox', { name: 'Find' }).fill(name);
  await dialog.getByRole('button', { name: new RegExp(name) }).press('Enter');
  const card = page.getByText(name, { exact: true });
  await expect(card).toBeVisible();
  // The slash went with it.
  await expect(page.getByRole('textbox', { name: 'Document text' })).not.toContainText('/');

  // The row's handle moves it with the arrow keys.
  const handle = page.getByRole('button', { name: 'Move By month' });
  await handle.focus();
  await page.keyboard.press('ArrowDown');
  const last = page.getByText('Last', { exact: true });
  await expect
    .poll(async () => (await page.getByRole('figure', { name: 'By month' }).boundingBox())!.y)
    .toBeGreaterThan((await last.boundingBox())!.y);
  await expect(page.getByRole('button', { name: 'Move By month' })).toBeFocused();

  // Its menu copies it, and takes the copy out again.
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Duplicate' }).press('Enter');
  const figures = page.getByRole('figure', { name: 'By month' });
  await expect(figures).toHaveCount(2);
  // The copy isn't saved yet, so it runs with its own SQL.
  await expectDrawn(figures.nth(1).getByRole('img'), lineColor);
  await page.getByRole('button', { name: 'Move By month' }).nth(1).press('Enter');
  await page.getByRole('menuitem', { name: 'Remove' }).press('Enter');
  await expect(figures).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(figures).toHaveCount(2);

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  const saved = await blocksOf(request, document.id);
  expect(saved.blocks.map((b) => b.text?.markdown ?? (b.row ? 'row' : 'link'))).toEqual([
    // With the row moved down, the text above it is one run.
    'First\n\nLast',
    'row',
    'row',
    'link',
  ]);
  const [one, two] = [saved.blocks[1]!.row!, saved.blocks[2]!.row!].map((r) => r.figures[0]!.chart.id);
  expect(one).not.toEqual(two);
  await expect(page.getByRole('link', { name: new RegExp(name) })).toHaveAttribute('href', `/charts/${linked.id}`);
  await expectDrawn(page.getByRole('figure', { name: 'By month' }).nth(1).getByRole('img'), lineColor);
});

test('a linked chart shows whole, with values chosen while editing that readers can’t change, and only to those who can open it', async ({
  page,
  data,
  request,
  viewerPage,
}) => {
  const { targets } = await call<{ targets: { target: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql: regionsSQL,
  });
  const region = { id: randomUUID(), name: 'Region', kind: 'FILTER_KIND_TEXT', targets: [targets[0]!.target] };
  const name = `Orders in ${madeUpWord()}`;
  const { chart: saved } = await call<{ chart: { id: string } }>(request, 'ChartService/CreateChart', {
    folderId: data.folder.id,
    input: {
      name,
      connectionId: data.connectionId,
      sql: regionsSQL,
      config: JSON.stringify(samples.table.config),
      filters: [region],
    },
  });
  const document = await makeDocument(request, data, `Linked ${madeUpWord()}`, {
    blocks: [text('Every order, by where it was made.'), { link: { kind: 'LINK_KIND_CHART', targetId: saved.id } }],
  });
  await page.goto(`/documents/${document.id}`);
  const linked = page.getByRole('figure', { name });
  await expect(linked.getByText('Linked', { exact: true })).toBeVisible();
  await expect(linked.getByRole('cell', { name: 'West' })).not.toHaveCount(0);
  const reading = (await linked.getByRole('table').boundingBox())!;

  // Its values are chosen while editing, on its own filter bar, and it runs again with them.
  await edit(page);
  // The chart is drawn as it reads: the text's own styles stop at it.
  await expect.poll(async () => (await linked.getByRole('table').boundingBox())!.width).toBeCloseTo(reading.width, 0);
  await linked.getByRole('button', { name: 'Region: As saved' }).click();
  const values = page.getByRole('combobox', { name: 'Values' });
  await values.fill('North');
  await values.press('Enter');
  await values.press('Escape');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(linked.getByRole('cell', { name: 'West' })).toHaveCount(0);
  await expect(linked.getByRole('cell', { name: 'North' })).not.toHaveCount(0);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);

  // Reading, they're in words, and can't be changed.
  await expect(linked.getByText('Region: North')).toBeVisible();
  await expect(linked.getByRole('button', { name: /Region/ })).toHaveCount(0);
  await expect(linked.getByRole('cell', { name: 'West' })).toHaveCount(0);
  const { blocks } = await blocksOf(request, document.id);
  expect(blocks[1]!.link).toMatchObject({ fixedValues: [{ filterId: region.id, value: { text: { values: ['North'] } } }] });

  // Shared the document but not the chart, a reader learns nothing of it, its values included, and nothing runs.
  await page.getByRole('button', { name: 'Share…' }).click();
  const sharing = page.getByRole('dialog', { name: `Share ${document.name}` });
  await sharing.getByRole('combobox', { name: 'Add people or groups' }).fill('vera');
  await page.getByRole('option', { name: viewer.name }).click();
  await sharing.getByRole('button', { name: 'Add', exact: true }).click();
  await sharing.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Document shared')).toBeVisible();
  const replies: string[] = [];
  const asked: string[] = [];
  viewerPage.on('request', (sent) => asked.push(sent.url()));
  viewerPage.on('response', async (response) => {
    if (response.url().endsWith('.DocumentService/GetDocument')) {
      replies.push(await response.text().catch(() => ''));
    }
  });
  await viewerPage.goto(`/documents/${document.id}`);
  await expect(viewerPage.getByText('A chart you don’t have access to')).toBeVisible();
  await expect(viewerPage.getByText('Every order, by where it was made.')).toBeVisible();
  await expect.poll(() => replies.length).toBeGreaterThan(0);
  expect(replies.join('\n')).not.toContain(name);
  expect(replies.join('\n')).not.toContain('North');
  expect(asked.filter((url) => url.endsWith('/RunChart'))).toEqual([]);

  // Opening it from the document opens the chart with its values.
  await linked.getByRole('link', { name }).click();
  await expect(page).toHaveURL(new RegExp(`/charts/${saved.id}\\?f\\.${region.id}=`));
  await expect(page.getByRole('button', { name: 'Region: North' })).toBeVisible();
});

test('clicking below the last block writes on a new line at the end', async ({ page, data, request }) => {
  const document = await makeDocument(request, data, 'The end', {
    blocks: [text('First'), row(chart(data, 'By month', samples.line))],
  });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  const below = page.getByTestId('below-the-text');
  await below.click({ position: { x: 300, y: 80 } });
  await page.keyboard.type('After the chart');
  // Below text, too, it's a new line, not the end of the last one.
  await below.click({ position: { x: 300, y: 80 } });
  await page.keyboard.type('And more');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  const saved = await blocksOf(request, document.id);
  expect(saved.blocks.map((b) => b.text?.markdown ?? 'row')).toEqual(['First', 'row', 'After the chart\n\nAnd more']);
});

test('a link in text goes to a Glint item chosen by name, or to an address', async ({ page, data, request }) => {
  const name = `Sales in ${madeUpWord()}`;
  const linked = await data.chart(name, samples.bars);
  const document = await makeDocument(request, data, 'Links', { blocks: [text('See the chart.')] });
  await page.goto(`/documents/${document.id}`);
  await edit(page);

  await page.getByText('See the chart.').dblclick({ position: { x: 70, y: 8 } });
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  await page.getByRole('textbox', { name: 'Address, or what to find in Glint' }).fill(name);
  await page.getByRole('button', { name: new RegExp(name) }).click();

  await page.getByText('See the').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More at ');
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  await page.getByRole('textbox', { name: 'Address, or what to find in Glint' }).fill('https://example.com/notes');
  await page.keyboard.press('Enter');

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'chart' })).toHaveAttribute('href', `/charts/${linked.id}`);
  await expect(page.getByRole('link', { name: 'https://example.com/notes' })).toBeVisible();
  const saved = await blocksOf(request, document.id);
  expect(saved.blocks[0]!.text!.markdown).toBe(`See the [chart](/charts/${linked.id}). More at https://example.com/notes`);
});

test('saving asks before overwriting someone else’s changes, leaving asks before dropping them, and Save as copies', async ({
  page,
  data,
  request,
  problems,
}) => {
  const document = await makeDocument(request, data, 'Mine', { blocks: [text('Hello.')] });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  await page.getByRole('textbox', { name: 'Title' }).fill('Mine, rewritten');

  // Someone else saves first.
  const { version } = await blocksOf(request, document.id);
  await call(request, 'DocumentService/UpdateDocument', {
    id: document.id,
    version,
    input: { name: 'Theirs', blocks: [text('Hello.')] },
  });
  await page.getByRole('button', { name: 'Save' }).click();
  const conflict = page.getByRole('dialog', { name: 'Someone else saved this document' });
  await expect(conflict).toBeVisible();
  problems.expect(/error response: 409 .*UpdateDocument$/);
  await conflict.getByRole('button', { name: 'Save anyway' }).click();
  await expect(page.getByRole('heading', { name: 'Mine, rewritten', level: 2 })).toBeVisible();

  // Leaving with unsaved changes asks first.
  await edit(page);
  await page.getByRole('textbox', { name: 'Description' }).fill('Not kept');
  await page.getByRole('link', { name: `Back to ${data.folder.name}` }).click();
  const leave = page.getByRole('dialog', { name: 'Leave without saving?' });
  await leave.getByRole('button', { name: 'Stay' }).click();
  await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Not kept');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByText('Not kept')).toHaveCount(0);

  // Save as copies it whole, under a new name.
  await chooseFromMenu(page.getByRole('button', { name: 'More for this document' }), 'Save as…');
  await page.getByRole('dialog', { name: 'Save as a new document' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Mine, rewritten (copy)', level: 2 })).toBeVisible();
  await expect(page.getByText('Hello.')).toBeVisible();
  expect(page.url()).not.toContain(document.id);
});
