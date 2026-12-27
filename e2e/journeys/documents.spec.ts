import { randomUUID } from 'node:crypto';

import type { APIRequestContext, Locator, Page } from '@playwright/test';

import { connectAIApp, showInConversation } from '../support/aiApp.ts';
import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { clickSwitch } from '../support/switches.ts';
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
  await chooseFromMenu(page.getByRole('button', { name: 'New in this folder' }), 'Document');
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
    document: {
      version: string;
      blocks: { id: string; text?: { markdown: string }; row?: Row; link?: object; table?: Table }[];
    };
  }>(request, 'DocumentService/GetDocument', { id });
  return document;
}
type Row = { figures: { chart: { id: string; title: string } }[] };
type Table = {
  headerRow?: boolean;
  headerColumn?: boolean;
  rows: { cells: { markdown?: string; align?: string }[] }[];
};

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
    `# What happened\n\nRefunds rose on **December 14**.\n\n## Why\n\nThe *sale* ran **all day**\n\n- [x] Checked the orders\n\n> It was the sale.`,
  );
  // A table written in Markdown is kept as a table of its own, which holds more than Markdown can.
  expect(saved.blocks[1]!.table).toEqual({
    headerRow: true,
    rows: [{ cells: [{ markdown: 'Day' }, { markdown: 'Refunds' }] }, { cells: [{ markdown: '14' }, { markdown: '40' }] }],
  });
  expect(saved.blocks[2]!.row!.figures[0]!.chart.title).toBe('By month');
});

test('a table is as wide as the text, read, written, or put in from the toolbar', async ({ page, data, request }) => {
  const table = '| Day | Refunds |\n| --- | --- |\n| 14 | 40 |';
  const document = await makeDocument(request, data, `Tables ${madeUpWord()}`, {
    blocks: [text(`Refunds rose on the day of the sale, and fell back after it.\n\n${table}\n\nThe next day was quiet.`)],
  });
  const words = page.getByText('Refunds rose on the day of the sale');
  const widthOf = async (locator: Locator) => (await locator.boundingBox())!.width;
  await page.goto(`/documents/${document.id}`);
  const width = await widthOf(words);
  expect(await widthOf(page.getByRole('table'))).toBeCloseTo(width, 0);

  await edit(page);
  const body = page.getByRole('textbox', { name: 'Document text' });
  await expect.poll(() => widthOf(body.getByRole('table'))).toBeCloseTo(width, 0);
  await body.getByText('The next day was quiet.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  await page.getByRole('dialog', { name: 'Table' }).getByRole('button', { name: 'Insert 3 × 2 table' }).click();
  await expect(body.getByRole('table')).toHaveCount(2);
  await expect.poll(() => widthOf(body.getByRole('table').nth(1))).toBeCloseTo(width, 0);
});

test('a table’s header row and column, and how each cell lines up, are set from its menu, kept, and read as written', async ({
  page,
  data,
  request,
}) => {
  const document = await makeDocument(request, data, `Cities ${madeUpWord()}`, { blocks: [text('Intro')] });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  const body = page.getByRole('textbox', { name: 'Document text' });

  // The slash finds a table by what's typed after it.
  const options = page.getByRole('button', { name: 'Table options' });
  await page.getByText('Intro', { exact: true }).click();
  await expect(options).toHaveCount(0);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/tab');
  const insert = page.getByRole('listbox', { name: 'Insert' });
  await expect(insert.getByRole('option')).toHaveCount(1);
  // Enter's key shows on the one it puts in.
  await expect(insert.getByRole('option', { name: 'Table', exact: true, selected: true })).toContainText('↵');
  await page.keyboard.press('Enter');
  await expect(insert).toHaveCount(0);
  await expect(body.getByRole('table')).toHaveCount(1);
  const cells = ['City', 'Sales', 'Note', 'York', '12', 'wet', 'Leeds', '9', 'dry'];
  for (const [i, cell] of cells.entries()) {
    await page.keyboard.type(cell);
    if (i < cells.length - 1) {
      await page.keyboard.press('Tab');
    }
  }
  await expect(body).not.toContainText('/tab');

  // Its options are at its right while it's being written, and its cells start on the left, headers too.
  const written = body.getByRole('table');
  const tableBox = (await written.boundingBox())!;
  const optionsBox = (await options.boundingBox())!;
  expect(optionsBox.x).toBeGreaterThan(tableBox.x + tableBox.width);
  expect(Math.abs(optionsBox.y - tableBox.y)).toBeLessThan(10);
  await expect(written.getByRole('columnheader', { name: 'Sales' })).toHaveCSS('text-align', 'left');

  // A new table has a header row, and its menu adds a header column beside it.
  await options.click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Header row' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Header column' })).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('menuitemcheckbox', { name: 'Header column' }).click();

  /** Lines up the cell with the text, its column, or its row, from the table's menu. */
  const align = async (text: string, scope: string, how: string) => {
    await body.getByText(text, { exact: true }).click();
    await options.click();
    // With the keyboard, as the pointer crosses the other ways to align on its way to a choice. The
    // keyboard goes to the first way once it's open.
    await page.getByRole('menuitem', { name: scope }).press('ArrowRight');
    await expect(page.getByRole('menuitemradio', { name: 'Left' })).toBeFocused();
    const choice = page.getByRole('menuitemradio', { name: how });
    await choice.press('Enter');
    await expect(choice).toHaveCount(0);
    await expect(body.locator('td, th', { hasText: new RegExp(`^${text}$`) })).toHaveCSS('text-align', how.toLowerCase());
  };
  await align('12', 'Align column', 'Right');
  await align('Leeds', 'Align row', 'Center');
  await align('wet', 'Align cell', 'Right');

  // Below the table, the slash's arrows choose a quote, then a code block.
  await page.getByTestId('below-the-text').click();
  await expect(options).toHaveCount(0);
  await page.keyboard.type('/');
  await expect(insert.getByRole('option', { name: 'Table' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(insert.getByRole('option', { name: 'Quote' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Said twice.');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/code');
  await page.keyboard.press('Enter');
  await page.keyboard.type('select 1');
  await expect(body.locator('blockquote')).toHaveText('Said twice.');
  await expect(body.locator('pre')).toHaveText('select 1');

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(body).toHaveCount(0);
  const saved = await blocksOf(request, document.id);
  expect(saved.blocks.map((b) => Object.keys(b).find((k) => k !== 'id'))).toEqual(['text', 'table', 'text']);
  expect(saved.blocks[1]!.table).toEqual({
    headerRow: true,
    headerColumn: true,
    rows: [
      { cells: [{ markdown: 'City' }, { markdown: 'Sales', align: 'TABLE_ALIGN_RIGHT' }, { markdown: 'Note' }] },
      { cells: [{ markdown: 'York' }, { markdown: '12', align: 'TABLE_ALIGN_RIGHT' }, { markdown: 'wet', align: 'TABLE_ALIGN_RIGHT' }] },
      {
        cells: [
          { markdown: 'Leeds', align: 'TABLE_ALIGN_CENTER' },
          { markdown: '9', align: 'TABLE_ALIGN_CENTER' },
          { markdown: 'dry', align: 'TABLE_ALIGN_CENTER' },
        ],
      },
    ],
  });
  expect(saved.blocks[2]!.text!.markdown).toContain('> Said twice.');
  expect(saved.blocks[2]!.text!.markdown).toContain('select 1');

  // Read, it's framed, its headers shaded and named for what they head, and each cell lines up as it was set.
  const table = page.getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveText(['City', 'Sales', 'Note']);
  await expect(table.getByRole('rowheader')).toHaveText(['York', 'Leeds']);
  await expect(table).toHaveCSS('border-top-width', '1px');
  const shade = (locator: Locator) => locator.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await shade(table.getByRole('columnheader', { name: 'City' }))).not.toBe(
    await shade(table.getByRole('cell', { name: '12' })),
  );
  expect(await shade(table.getByRole('rowheader', { name: 'York' }))).toBe(
    await shade(table.getByRole('columnheader', { name: 'City' })),
  );
  await expect(table.getByRole('cell', { name: '12' })).toHaveCSS('text-align', 'right');
  await expect(table.getByRole('rowheader', { name: 'Leeds' })).toHaveCSS('text-align', 'center');
  await expect(table.getByRole('cell', { name: 'wet' })).toHaveCSS('text-align', 'right');
  await expect(table.getByRole('columnheader', { name: 'Note' })).toHaveCSS('text-align', 'left');
  await expect(table.getByRole('cell', { name: 'dry' })).toHaveCSS('text-align', 'center');

  // Written again, nothing moves below the text's first line, where an empty description's box comes in.
  const watched = [page.getByText('Intro', { exact: true }), table.getByText('City'), table.getByText('dry')];
  const fromIntro = async () => {
    const [intro, ...rest] = await placesOf(watched);
    return rest.map((box) => ({ x: box.x - intro!.x, y: box.y - intro!.y }));
  };
  const reading = await fromIntro();
  await edit(page);
  const editing = await fromIntro();
  editing.forEach((box, i) => {
    expect(Math.abs(box.x - reading[i]!.x), `left of ${i}`).toBeLessThan(1);
    expect(Math.abs(box.y - reading[i]!.y), `top of ${i}`).toBeLessThan(1);
  });
  await body.getByText('dry', { exact: true }).click();
  await options.click();
  await page.getByRole('menuitemcheckbox', { name: 'Header row' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(body).toHaveCount(0);
  await expect(table.getByRole('columnheader')).toHaveCount(0);
  await expect(table.getByRole('rowheader')).toHaveText(['City', 'York', 'Leeds']);
  expect((await blocksOf(request, document.id)).blocks[1]!.table).toMatchObject({ headerColumn: true });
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

  // A slash on an empty line opens the Insert menu there, and what's typed after it finds what to insert.
  await page.getByText('Last', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  const insert = page.getByRole('listbox', { name: 'Insert' });
  const linkItem = insert.getByRole('option', { name: 'Link to a chart, dashboard, or document…' });
  await expect(linkItem).toBeVisible();
  await page.keyboard.type('link');
  await expect(insert.getByRole('option')).toHaveCount(1);
  await expect(linkItem).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Link to a chart, dashboard, or document' });
  // The keyboard stays in the dialog once the menu has closed, rather than going back to the text.
  await expect(dialog.getByRole('textbox', { name: 'Find' })).toBeFocused();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(dialog.getByRole('textbox', { name: 'Find' })).toBeFocused();
  await dialog.getByRole('textbox', { name: 'Find' }).fill(name);
  await dialog.getByRole('button', { name: new RegExp(name) }).press('Enter');
  const card = page.getByText(name, { exact: true });
  await expect(card).toBeVisible();
  // The slash went with it, and what was typed after it.
  await expect(page.getByRole('textbox', { name: 'Document text' })).not.toContainText('/');

  // The row's handle moves it with the arrow keys.
  const handle = page.getByRole('button', { name: 'Move By month', exact: true });
  await handle.focus();
  await page.keyboard.press('ArrowDown');
  const last = page.getByText('Last', { exact: true });
  await expect
    .poll(async () => (await page.getByRole('figure', { name: 'By month' }).boundingBox())!.y)
    .toBeGreaterThan((await last.boundingBox())!.y);
  await expect(page.getByRole('button', { name: 'Move By month', exact: true })).toBeFocused();

  // Its tools copy it, and take the copy out again.
  await page.getByRole('button', { name: 'Duplicate By month' }).press('Enter');
  const figures = page.getByRole('figure', { name: 'By month' });
  await expect(figures).toHaveCount(2);
  // The copy isn't saved yet, so it runs with its own SQL.
  await expectDrawn(figures.nth(1).getByRole('img'), lineColor);
  await page.getByRole('button', { name: 'Remove By month' }).nth(1).press('Enter');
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

  // Duplicate copies it whole, under a new name.
  await page.getByRole('button', { name: 'Duplicate…' }).click();
  await page.getByRole('dialog', { name: 'Duplicate document' }).getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByRole('heading', { name: 'Mine, rewritten (copy)', level: 2 })).toBeVisible();
  await expect(page.getByText('Hello.')).toBeVisible();
  expect(page.url()).not.toContain(document.id);
});

/** The document's rows as the server has them, each by its charts' titles. */
async function rowsOf(request: APIRequestContext, id: string) {
  const { blocks } = await blocksOf(request, id);
  return blocks.flatMap((b) => (b.row ? [b.row.figures.map((f) => f.chart.title).join(' + ')] : []));
}

/** Chooses from the toolbar's Insert menu, which puts it where the cursor is. */
async function insert(page: Page, item: string) {
  await chooseFromMenu(page.locator('.glint-editor-bar').getByRole('button', { name: 'Insert' }), item);
}

test('charts are made in a document, or copied from a saved chart or a dashboard’s, and each copy stands apart from its original', async ({
  page,
  data,
  request,
}) => {
  const saved = await data.chart('Monthly sales', samples.line);
  const dashboard = await data.dashboard(`Sales ${madeUpWord()}`, { 'By region': samples.bars });
  const document = await makeDocument(request, data, 'Copies', { blocks: [text('Intro')] });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  await page.getByTestId('below-the-text').click();

  // A saved chart's copy says that it won't follow the original.
  await insert(page, 'Copy a saved chart…');
  const fromSaved = page.getByRole('dialog', { name: 'Copy a saved chart' });
  await expect(fromSaved.getByText(/It won’t change when the original does/)).toBeVisible();
  await fromSaved.getByText(data.folder.name).click();
  await fromSaved.getByRole('button', { name: /Monthly sales/ }).click();
  await expect(fromSaved).toBeHidden();
  await expectDrawn(page.getByRole('figure', { name: 'Monthly sales' }).getByRole('img'), lineColor);

  // A dashboard's chart is chosen from the dashboard.
  await insert(page, 'Copy a chart from a dashboard…');
  const fromDashboard = page.getByRole('dialog', { name: 'Copy a chart from a dashboard' });
  await fromDashboard.getByText(data.folder.name).click();
  await fromDashboard.getByRole('button', { name: new RegExp(dashboard.name) }).click();
  await fromDashboard.getByRole('button', { name: /By region/ }).click();
  await expect(fromDashboard).toBeHidden();
  await expectDrawn(page.getByRole('figure', { name: 'By region' }).getByRole('img'), barColor);

  // A new chart is made in the chart editor, and Cancel leaves nothing behind.
  await insert(page, 'New chart');
  await expect(page).toHaveURL(new RegExp(`/documents/${document.id}/charts/[0-9a-f-]+$`));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(`/documents/${document.id}`);
  await expect(page.getByRole('figure')).toHaveCount(2);
  await page.getByTestId('below-the-text').click();
  await insert(page, 'New chart');
  await page.getByRole('textbox', { name: 'SQL' }).fill(samples.bars.sql);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByRole('textbox', { name: 'Chart name' }).fill('Orders');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(`/documents/${document.id}`);
  // Still editing, with the draft as it was.
  await expect(page.getByRole('textbox', { name: 'Document text' })).toBeVisible();
  await expect(page.getByRole('figure')).toHaveCount(3);
  // It shows what the editor ran, drawn as the editor suggested, in Glint's first color.
  await expectDrawn(page.getByRole('figure', { name: 'Orders' }).getByRole('img'), '#7a45e0');

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  expect(await rowsOf(request, document.id)).toEqual(['Monthly sales', 'By region', 'Orders']);

  // The originals change and go; the copies don't.
  await call(request, 'ChartService/RenameChart', { id: saved.id, name: 'Renamed' });
  await call(request, 'DashboardService/DeleteDashboard', { id: dashboard.id });
  await page.reload();
  await expectDrawn(page.getByRole('figure', { name: 'Monthly sales' }).getByRole('img'), lineColor);
  await expectDrawn(page.getByRole('figure', { name: 'By region' }).getByRole('img'), barColor);
});

test('two charts share a row, its split and height change by dragging or with the keys, and captions are written under them', async ({
  page,
  data,
  request,
}) => {
  const document = await makeDocument(request, data, 'Rows', {
    blocks: [row(chart(data, 'By month', samples.line)), row(chart(data, 'By region', samples.bars)), text('After')],
  });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  const byMonth = page.getByRole('figure', { name: 'By month' });
  const byRegion = page.getByRole('figure', { name: 'By region' });
  await expectDrawn(byRegion.getByRole('img'), barColor);

  // A chart's tools are on its top right: Edit, Add beside, Caption, Duplicate, Remove, and the one handle that moves it.
  await byRegion.hover();
  const tools = page.locator('.glint-figure', { has: byRegion }).locator('.glint-figure-tools').getByRole('button');
  await expect
    .poll(() => tools.evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))))
    .toEqual([
    'Edit By region',
    'Add beside By region',
    'Caption for By region',
    'Duplicate By region',
    'Remove By region',
    'Move By region',
    ]);
  const toolsBox = (await page.locator('.glint-figure', { has: byRegion }).locator('.glint-figure-tools').boundingBox())!;
  const regionBox = (await byRegion.boundingBox())!;
  expect(toolsBox.x + toolsBox.width).toBeGreaterThan(regionBox.x + regionBox.width - 20);
  // The handle's menu holds the ways to move it, such as beside the one above.
  await chooseFromMenu(page.getByRole('button', { name: 'Move By region', exact: true }), 'Move beside the one above');
  await expect.poll(async () => (await byRegion.boundingBox())!.y).toBeLessThan((await byMonth.boundingBox())!.y + 2);

  // The line between them moves in twelfths, with the keys and by dragging, from a quarter to three quarters.
  const split = page.getByRole('separator', { name: 'Width of the charts' });
  await expect(split).toHaveAttribute('aria-valuenow', '6');
  await split.focus();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('ArrowRight');
  }
  await expect(split).toHaveAttribute('aria-valuenow', '9');
  await expect
    .poll(async () => (await byMonth.boundingBox())!.width / (await byRegion.boundingBox())!.width)
    .toBeGreaterThan(2.5);
  const rowBox = (await page.locator('[data-row-id]').first().boundingBox())!;
  const line = (await split.boundingBox())!;
  // By its middle, clear of the toolbar over the top of the window.
  const middle = line.y + line.height / 2;
  await page.mouse.move(line.x + line.width / 2, middle);
  await page.mouse.down();
  await page.mouse.move(rowBox.x + rowBox.width / 3, middle, { steps: 5 });
  await page.mouse.up();
  await expect(split).toHaveAttribute('aria-valuenow', '4');

  // So does the bottom edge, in steps of 40px.
  const edge = page.getByRole('separator', { name: 'Height of the charts' });
  await expect(edge).toHaveAttribute('aria-valuenow', '360');
  await edge.focus();
  await page.keyboard.press('ArrowDown');
  await expect(edge).toHaveAttribute('aria-valuenow', '400');
  const bottom = (await edge.boundingBox())!;
  await page.mouse.move(bottom.x + 200, bottom.y + bottom.height / 2);
  await page.mouse.down();
  await page.mouse.move(bottom.x + 200, bottom.y + bottom.height / 2 - 85, { steps: 5 });
  await page.mouse.up();
  await expect(edge).toHaveAttribute('aria-valuenow', '320');
  await expect.poll(async () => Math.round((await byMonth.boundingBox())!.height)).toBe(320);

  // A caption is turned on from the chart's tools, and written under it, with only what a caption holds.
  await byMonth.hover();
  await page.getByRole('button', { name: 'Caption for By month' }).click();
  const caption = byMonth.getByRole('textbox', { name: 'Caption' });
  await expect(caption).toBeFocused();
  await page.keyboard.type('Most came from **Leeds**.');
  await expect(caption.locator('strong')).toHaveText('Leeds');
  await page.keyboard.press('Enter');
  await expect(caption.locator('p')).toHaveCount(1);
  await page.keyboard.press('Escape');

  // A figure goes to its own row from its menu, and back beside the other by dragging it there.
  await byRegion.hover();
  await chooseFromMenu(page.getByRole('button', { name: 'Move By region', exact: true }), 'Move to its own row');
  await expect.poll(async () => (await byRegion.boundingBox())!.y).toBeGreaterThan((await byMonth.boundingBox())!.y + 300);
  /** Drags a chart by its handle to a point, and says what would happen there before letting go. */
  const drag = async (figure: Locator, title: string, where: () => Promise<{ x: number; y: number }>, shows: Locator) => {
    // With the handle clear of the toolbar over the top of the window.
    await page.evaluate(() => window.scrollTo(0, 0));
    await figure.hover();
    const to = await where();
    const handle = (await page.getByRole('button', { name: `Move ${title}`, exact: true }).boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await expect(shows).toHaveCount(1);
    await page.mouse.up();
  };
  await drag(
    byRegion,
    'By region',
    async () => {
      const target = (await byMonth.boundingBox())!;
      return { x: target.x + 40, y: target.y + target.height / 2 };
    },
    page.locator('[data-landing="left"]'),
  );
  await expect.poll(async () => (await byRegion.boundingBox())!.x).toBeLessThan((await byMonth.boundingBox())!.x);
  await expect(page.locator('[data-row-id]')).toHaveCount(1);

  // Dragged below the text, a chart takes a row of its own there.
  const after = page.getByText('After', { exact: true });
  await drag(
    byMonth,
    'By month',
    async () => {
      const box = (await after.boundingBox())!;
      return { x: box.x + 100, y: box.y + box.height + 8 };
    },
    page.locator('.glint-drop-line'),
  );
  await expect.poll(async () => (await byMonth.boundingBox())!.y).toBeGreaterThan((await after.boundingBox())!.y);
  await expect(page.locator('[data-row-id]')).toHaveCount(2);

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  const { blocks } = await blocksOf(request, document.id);
  expect(blocks.map((b) => (b.row ? 'row' : b.text!.markdown))).toEqual(['row', 'After', 'row']);
  const rows = blocks.flatMap((b) => (b.row ? [b.row] : [])) as unknown as {
    height: number;
    figures: { chart: { title: string; caption: string } }[];
  }[];
  expect(rows.map((r) => r.figures.map((f) => f.chart.title))).toEqual([['By region'], ['By month']]);
  expect(rows.map((r) => r.height)).toEqual([320, 320]);
  expect(rows[1]!.figures[0]!.chart.caption).toBe('Most came from **Leeds**.');
  await expect(byMonth.locator('figcaption strong')).toHaveText('Leeds');
  await expect(byRegion.locator('figcaption')).toHaveCount(0);
});

test('a caption is turned on and off from its figure’s tools, and reads inside the figure’s border', async ({
  page,
  data,
  request,
}) => {
  const document = await makeDocument(request, data, 'Captions', {
    blocks: [row(chart(data, 'By region', samples.bars, { caption: 'Most in the **North**.' })), row(chart(data, 'By month', samples.line))],
  });
  await page.goto(`/documents/${document.id}`);
  const byRegion = page.getByRole('figure', { name: 'By region' });
  const byMonth = page.getByRole('figure', { name: 'By month' });

  // Read, the caption is inside the chart's border, which runs on around it.
  const box = byRegion.locator('.mantine-Paper-root').first();
  const caption = byRegion.locator('figcaption');
  await expect(caption.locator('strong')).toHaveText('North');
  const [above, below] = await placesOf([box, caption]);
  expect(below!.x).toBe(above!.x);
  expect(below!.width).toBe(above!.width);
  expect(Math.abs(below!.y - (above!.y + above!.height))).toBeLessThan(1);
  const edges = await Promise.all(
    [box, caption].map((l) =>
      l.evaluate((e) => {
        const style = getComputedStyle(e);
        return { color: style.borderLeftColor, top: style.borderTopWidth, bottom: style.borderBottomWidth };
      }),
    ),
  );
  expect(edges[1]!.color).toBe(edges[0]!.color);
  expect(edges[0]!.bottom).toBe('0px');
  expect(edges[1]!.top).toBe('0px');
  await expect(byMonth.locator('figcaption')).toHaveCount(0);

  // Editing, each chart's Caption says whether it has one.
  await edit(page);
  await byRegion.hover();
  const regionCaption = page.getByRole('button', { name: 'Caption for By region' });
  await expect(regionCaption).toHaveAttribute('aria-pressed', 'true');
  await byMonth.hover();
  const monthCaption = page.getByRole('button', { name: 'Caption for By month' });
  await expect(monthCaption).toHaveAttribute('aria-pressed', 'false');
  await expect(byMonth.getByRole('textbox', { name: 'Caption' })).toHaveCount(0);

  // On, it's ready to write in, inside the border.
  await monthCaption.click();
  await expect(monthCaption).toHaveAttribute('aria-pressed', 'true');
  await expect(byMonth.getByRole('textbox', { name: 'Caption' })).toBeFocused();
  await page.keyboard.type('Rising since **May**.');
  await expect(byMonth.locator('figcaption').getByRole('textbox', { name: 'Caption' })).toBeVisible();

  // Off, its words go, and Undo brings them back.
  await byRegion.hover();
  await regionCaption.click();
  await expect(byRegion.getByRole('textbox', { name: 'Caption' })).toHaveCount(0);
  await expect(byRegion.locator('figcaption')).toHaveCount(0);
  await page.locator('.glint-editor-bar').getByRole('button', { name: 'Undo' }).click();
  await expect(byRegion.getByRole('textbox', { name: 'Caption' }).locator('strong')).toHaveText('North');
  await regionCaption.click();
  await expect(byRegion.locator('figcaption')).toHaveCount(0);

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  const { blocks } = await blocksOf(request, document.id);
  const captions = blocks.map((b) => (b.row!.figures[0]!.chart as { caption?: string }).caption ?? '');
  expect(captions).toEqual(['', 'Rising since **May**.']);
  await expect(byRegion.locator('figcaption')).toHaveCount(0);
  await expect(byMonth.locator('figcaption strong')).toHaveText('May');
});

test('a link card’s caption is turned on from its tools, reads inside its border, and the card opens as one piece with it', async ({
  page,
  data,
  request,
}) => {
  const chartName = `Orders in ${madeUpWord()}`;
  const { chart: saved } = await call<{ chart: { id: string } }>(request, 'ChartService/CreateChart', {
    folderId: data.folder.id,
    input: { name: chartName, connectionId: data.connectionId, sql: regionsSQL, config: JSON.stringify(samples.table.config) },
  });
  const other = await makeDocument(request, data, `Last year ${madeUpWord()}`, {});
  const document = await makeDocument(request, data, 'Linked captions', {
    blocks: [
      text('What came before.'),
      { link: { kind: 'LINK_KIND_DOCUMENT', targetId: other.id, caption: `As **before**: see [the orders](/charts/${saved.id}).` } },
      { link: { kind: 'LINK_KIND_CHART', targetId: saved.id } },
    ],
  });
  await page.goto(`/documents/${document.id}`);
  const card = page.getByRole('figure', { name: /As before/ });
  const linked = page.getByRole('figure', { name: chartName });

  // Read, the caption is inside the card's border, which runs on around it.
  const box = card.locator('.mantine-Paper-root').first();
  const caption = card.locator('figcaption');
  await expect(caption.locator('strong')).toHaveText('before');
  const [above, below] = await placesOf([box, caption]);
  expect(below!.x).toBe(above!.x);
  expect(below!.width).toBe(above!.width);
  expect(Math.abs(below!.y - (above!.y + above!.height))).toBeLessThan(1);
  const edges = await Promise.all(
    [box, caption].map((l) =>
      l.evaluate((e) => {
        const style = getComputedStyle(e);
        return { color: style.borderLeftColor, top: style.borderTopWidth, bottom: style.borderBottomWidth };
      }),
    ),
  );
  expect(edges[1]!.color).toBe(edges[0]!.color);
  expect(edges[0]!.bottom).toBe('0px');
  expect(edges[1]!.top).toBe('0px');
  await expect(linked.locator('figcaption')).toHaveCount(0);

  // The card and its caption lift as one, and open the document from anywhere but the caption's own link.
  await box.hover();
  await expect.poll(() => card.evaluate((e) => getComputedStyle(e).transform)).not.toBe('none');
  await expect(card.getByRole('link', { name: other.name })).toBeVisible();
  await caption.getByRole('link', { name: 'the orders' }).click();
  await expect(page).toHaveURL(new RegExp(`/charts/${saved.id}$`));
  await page.goBack();
  await card.getByText(`In ${data.folder.name}`).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${other.id}$`));
  await page.goBack();

  // Editing, a linked chart's Caption turns one on, ready to write in, inside its border.
  await edit(page);
  await linked.hover();
  const chartCaption = page.getByRole('button', { name: `Caption for ${chartName}` });
  await expect(chartCaption).toHaveAttribute('aria-pressed', 'false');
  await chartCaption.click();
  await expect(linked.getByRole('textbox', { name: 'Caption' })).toBeFocused();
  await page.keyboard.type('Orders by **region**.');
  await expect(linked.locator('figcaption').getByRole('textbox', { name: 'Caption' })).toBeVisible();

  // Off, a card's words go, and Undo brings them back.
  await card.hover();
  const cardCaption = page.getByRole('button', { name: `Caption for ${other.name}` });
  await expect(cardCaption).toHaveAttribute('aria-pressed', 'true');
  await cardCaption.click();
  await expect(page.locator('figcaption')).toHaveCount(1);
  await page.locator('.glint-editor-bar').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('figcaption')).toHaveCount(2);
  await expect(cardCaption).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  const { blocks } = await blocksOf(request, document.id);
  expect(blocks.slice(1).map((b) => (b.link as { caption?: string }).caption ?? '')).toEqual([
    `As **before**: see [the orders](/charts/${saved.id}).`,
    'Orders by **region**.',
  ]);
  await expect(linked.locator('figcaption strong')).toHaveText('region');
});

test('a caption shows where it’s being written and what’s selected in it, though its row is selected', async ({
  page,
  data,
  request,
}) => {
  const document = await makeDocument(request, data, 'Cursor', {
    blocks: [row(chart(data, 'By region', samples.bars, { caption: 'Most in the North.' }), chart(data, 'By month', samples.line))],
  });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  /** The caret's color and the selection's, in a caption: transparent ones can't be seen. */
  const seen = (caption: Locator) =>
    caption.evaluate((e) => ({
      caret: getComputedStyle(e).caretColor,
      selection: getComputedStyle(e.querySelector('p')!, '::selection').backgroundColor,
    }));
  const hidden = 'rgba(0, 0, 0, 0)';

  // Turned on, it's written in while its row is selected.
  const byMonth = page.getByRole('figure', { name: 'By month' });
  await byMonth.hover();
  await page.getByRole('button', { name: 'Caption for By month' }).click();
  await expect(page.locator('.ProseMirror-selectednode [data-row-id]')).toHaveCount(1);
  const written = byMonth.getByRole('textbox', { name: 'Caption' });
  await page.keyboard.type('Rising');
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await page.evaluate(() => String(window.getSelection()))).toBe('g');
  const shown = await seen(written);
  expect(shown.caret).not.toBe(hidden);
  expect(shown.selection).not.toBe(hidden);

  // So is another, clicked into.
  const other = page.getByRole('figure', { name: 'By region' }).getByRole('textbox', { name: 'Caption' });
  await other.click();
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Shift+ArrowLeft');
  }
  expect(await page.evaluate(() => String(window.getSelection()))).toBe('North.');
  const again = await seen(other);
  expect(again.caret).not.toBe(hidden);
  expect(again.selection).not.toBe(hidden);

  // One that isn't being written stays hidden in its row's selection, as the rest of the row does.
  await expect(page.locator('.ProseMirror-hideselection')).toHaveCount(1);
  expect((await seen(written)).selection).toBe(hidden);
});

test('a chart on the Query page, or a dashboard’s opened chart, is added to a document with the values its filters have there', async ({
  page,
  data,
  request,
}) => {
  const { targets } = await call<{ targets: { target: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql: regionsSQL,
  });
  const filterId = randomUUID();
  const { chart: saved } = await call<{ chart: { id: string } }>(request, 'ChartService/CreateChart', {
    folderId: data.folder.id,
    input: {
      name: 'Orders by region',
      connectionId: data.connectionId,
      sql: regionsSQL,
      config: JSON.stringify(samples.table.config),
      filters: [{ id: filterId, name: 'Region', kind: 'FILTER_KIND_TEXT', targets: [targets[0]!.target] }],
    },
  });
  const document = await makeDocument(request, data, `Regions ${madeUpWord()}`, { blocks: [text('Intro')] });

  await page.goto(`/charts/${saved.id}?f.${filterId}=${encodeURIComponent('in:["North"]')}`);
  await expect(page.getByRole('cell', { name: 'North' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'West' })).toHaveCount(0);
  await chooseFromMenu(page.getByRole('button', { name: 'More ways to save' }), 'Add to a document…');
  const dialog = page.getByRole('dialog', { name: 'Add to a document' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: new RegExp(document.name) }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: `Open ${document.name}` }).click();
  await expect(page).toHaveURL(`/documents/${document.id}`);
  const added = page.getByRole('figure', { name: 'Orders by region' });
  await expect(added.getByText('Region: North')).toBeVisible();
  await expect(added.getByRole('cell', { name: 'North' })).toHaveCount(2);
  await expect(added.getByRole('cell', { name: 'West' })).toHaveCount(0);

  // An opened dashboard chart goes into a new document.
  const dashboard = await data.dashboard(`Sales ${madeUpWord()}`, { 'By region': samples.bars });
  await page.goto(`/dashboards/${dashboard.id}`);
  await page.getByRole('region', { name: 'By region' }).getByRole('link', { name: 'By region' }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/ }), barColor);
  await chooseFromMenu(page.getByRole('button', { name: 'More ways to save' }), 'Add to a document…');
  await page.getByRole('dialog', { name: 'Add to a document' }).getByRole('button', { name: 'New document…' }).click();
  const naming = page.getByRole('dialog', { name: 'Add to a new document' });
  const name = `From the dashboard ${madeUpWord()}`;
  await naming.getByRole('textbox', { name: 'Name' }).fill(name);
  await naming.getByRole('button', { name: 'Create document' }).click();
  await expect(naming).toBeHidden();
  await page.getByRole('button', { name: `Open ${name}` }).click();
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible();
  await expectDrawn(page.getByRole('figure', { name: 'By region' }).getByRole('img'), barColor);
});

const ordersSQL = `SELECT region, amount FROM orders WHERE ordered_at >= '2025-01-01' ORDER BY id`;
const january = { time: { absolute: { from: { value: '2026-01-01', inclusive: true }, to: { value: '2026-02-01' } } } };

/** A date filter on when orders were made, for ordersSQL. */
async function orderedFilter(request: APIRequestContext, data: Data) {
  const { targets } = await call<{ targets: { target: string; kind: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql: ordersSQL,
  });
  const date = targets.find((t) => t.kind === 'FILTER_KIND_DATE')!;
  return { id: randomUUID(), name: 'Ordered', kind: 'FILTER_KIND_DATE', targets: [date.target] };
}

/** The chart editor's chip for a filter. */
const chip = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Chart filters' }).getByRole('button', { name: new RegExp(`^${name}: `) });

/** Chooses days in the chart editor's filter, between two dates. */
async function chooseDays(page: Page, name: string, from: string, to: string) {
  await chip(page, name).click();
  await page.getByLabel('From', { exact: true }).fill(from);
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByRole('button', { name: 'Apply' }).click();
}

test('a reader opens a document’s chart to look at other days, and an editor saves the days chosen back into it', async ({
  page,
  data,
  request,
}) => {
  const ordered = await orderedFilter(request, data);
  const document = await makeDocument(request, data, `January ${madeUpWord()}`, {
    blocks: [
      text('Intro'),
      row(
        chart(data, 'Orders', { sql: ordersSQL, config: samples.table.config }, {
          filters: [ordered],
          fixedValues: [{ filterId: ordered.id, value: january }],
          caption: 'January’s orders.',
        }),
      ),
    ],
  });
  await page.goto(`/documents/${document.id}`);
  const figure = page.getByRole('figure', { name: 'Orders' });
  await expect(figure.getByText('Jan 1 – Jan 31, 2026')).toBeVisible();
  await expect(figure.getByRole('cell', { name: 'North' })).toHaveCount(1);
  await expect(figure.getByRole('cell', { name: 'East' })).toHaveCount(0);

  // Its title opens it with the document's values, which change only what this reader sees.
  await figure.getByRole('link', { name: 'Orders' }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${document.id}/charts/[0-9a-f-]+$`));
  await expect(page.getByText(/^From the document: January/)).toBeVisible();
  await expect(chip(page, 'Ordered')).toHaveAccessibleName('Ordered: Jan 1 – Jan 31, 2026');
  await expect(page.getByRole('cell', { name: 'South' })).toBeVisible();

  // It runs through the document, with the days chosen in place of the document's.
  const ran = page.waitForRequest((r) => r.url().endsWith('/glint.v1.DocumentService/RunDocumentChart'));
  await chooseDays(page, 'Ordered', '2026-02-01', '2026-02-28');
  const asked = (await ran).postDataJSON() as { chartFilters: { filterId: string }[]; noFixedValues: boolean };
  expect(asked.chartFilters.map((v) => v.filterId)).toEqual([ordered.id]);
  expect(asked.noFixedValues).toBe(true);
  await expect(page.getByRole('cell', { name: 'East' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'South' })).toHaveCount(0);

  // An editor saves them back into the document, where the chart keeps its place and caption.
  await page.getByRole('button', { name: 'Save to the document' }).click();
  await expect(page).toHaveURL(`/documents/${document.id}`);
  await expect(figure.getByText('Feb 1 – Feb 28, 2026')).toBeVisible();
  await expect(figure.getByRole('cell', { name: 'East' })).toBeVisible();
  await expect(figure.getByText('January’s orders.')).toBeVisible();
  expect(await rowsOf(request, document.id)).toEqual(['Orders']);

  // Saved as a new chart instead, the document stays as it was.
  await figure.getByRole('link', { name: 'Orders' }).click();
  await chooseDays(page, 'Ordered', '2026-03-01', '2026-03-31');
  await expect(page.getByRole('cell', { name: 'West' })).toBeVisible();
  await chooseFromMenu(page.getByRole('button', { name: 'More ways to save' }), 'Save as a new chart…');
  const saving = page.getByRole('dialog', { name: 'Save as a new chart' });
  await saving.getByRole('textbox', { name: 'Name' }).fill('March’s orders');
  await saving.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL((url) => url.pathname.startsWith('/charts/'));
  await page.goto(`/documents/${document.id}`);
  await expect(figure.getByText('Feb 1 – Feb 28, 2026')).toBeVisible();
});

test('a chart’s date is chosen on it while editing, and a relative date says that it moves', async ({
  page,
  data,
  request,
}) => {
  const ordered = await orderedFilter(request, data);
  await call(request, 'ChartService/CreateChart', {
    folderId: data.folder.id,
    input: {
      name: 'Orders by day',
      connectionId: data.connectionId,
      sql: ordersSQL,
      config: JSON.stringify(samples.table.config),
      filters: [ordered],
    },
  });
  const document = await makeDocument(request, data, `Dates ${madeUpWord()}`, { blocks: [text('Intro')] });
  await page.goto(`/documents/${document.id}`);
  await edit(page);
  await page.getByTestId('below-the-text').click();

  // A copy starts with its filter as written, and its date is chosen on it.
  await insert(page, 'Copy a saved chart…');
  const copying = page.getByRole('dialog', { name: 'Copy a saved chart' });
  await copying.getByText(data.folder.name).click();
  await copying.getByRole('button', { name: /Orders by day/ }).click();
  const figure = page.getByRole('figure', { name: 'Orders by day' });
  const values = figure.getByRole('group', { name: 'Values for the chart’s filters' });
  await expect(figure.getByRole('cell', { name: 'East' })).toBeVisible();
  await values.getByRole('button', { name: 'Ordered: As written' }).click();
  await page.getByLabel('From', { exact: true }).fill('2026-01-01');
  await page.getByLabel('To', { exact: true }).fill('2026-01-31');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(values.getByRole('button', { name: 'Ordered: Jan 1 – Jan 31, 2026' })).toBeVisible();
  await expect(figure.getByRole('cell', { name: 'South' })).toBeVisible();
  await expect(figure.getByRole('cell', { name: 'East' })).toHaveCount(0);

  // A relative date says that it moves, and offers the days it covers now.
  await page.getByRole('button', { name: 'Edit Orders by day' }).click();
  await expect(chip(page, 'Ordered')).toHaveAccessibleName('Ordered: Jan 1 – Jan 31, 2026');
  await chip(page, 'Ordered').click();
  await page.getByRole('group', { name: 'Common periods' }).getByRole('button', { name: 'This year' }).click();
  const year = new Date().getFullYear();
  const offer = page.getByRole('alert', { name: 'Ordered moves' });
  await expect(offer).toContainText('Ordered: This year moves as time passes');
  await offer.getByRole('button', { name: `Use Jan 1 – Dec 31, ${year} instead` }).click();
  await expect(chip(page, 'Ordered')).toHaveAccessibleName(`Ordered: Jan 1 – Dec 31, ${year}`);
  await expect(offer).toHaveCount(0);

  // Taking the filter away says that Done takes its value out of the document.
  await page.getByRole('tab', { name: 'Filters' }).click();
  await clickSwitch(page, 'Filter by ordered_at in the main query');
  await expect(page.getByRole('alert', { name: 'Values that go' })).toContainText(
    'doesn’t have the filter for Jan 1 – Jan 31, 2026 any more',
  );
  // Once the run without it is done, the only Cancel is the editor's own, not the one that stops a run.
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Cancel' }).click();

  // Kept, a relative date says so in the document.
  await page.getByRole('button', { name: 'Edit Orders by day' }).click();
  await chip(page, 'Ordered').click();
  await page.getByRole('group', { name: 'Common periods' }).getByRole('button', { name: 'This year' }).click();
  await expect(page.getByRole('alert', { name: 'Ordered moves' })).toBeVisible();
  const done = page.getByRole('button', { name: 'Done' });
  await expect(done).not.toHaveAttribute('aria-disabled', 'true');
  await done.click();

  // Back in the document, it offers the days again, and runs with each value chosen, which Undo takes back.
  await expect(values.getByRole('button', { name: 'Ordered: This year' })).toBeVisible();
  await expect(values.getByRole('button', { name: `Use Jan 1 – Dec 31, ${year} for Ordered instead` })).toBeVisible();
  await values.getByRole('button', { name: 'Ordered: This year' }).click();
  await page.getByLabel('From', { exact: true }).fill('2026-03-01');
  await page.getByLabel('To', { exact: true }).fill('2026-03-31');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(values.getByRole('button', { name: 'Ordered: Mar 1 – Mar 31, 2026' })).toBeVisible();
  await expect(figure.getByRole('cell', { name: 'West' })).toBeVisible();
  await expect(figure.getByRole('cell', { name: 'East' })).toHaveCount(0);
  await page.locator('.glint-editor-bar').getByRole('button', { name: 'Undo' }).click();
  await expect(values.getByRole('button', { name: 'Ordered: This year' })).toBeVisible();

  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveCount(0);
  await expect(figure.getByText('This year, up to today')).toBeVisible();
});

test('tags are written in Settings, offered only from documents the person can see, and found by search', async ({
  page,
  data,
  request,
  editorRequest,
}) => {
  const word = madeUpWord();
  const used = `${word}refunds`;
  const secret = `${word}layoffs`;
  // The editor's own document, which the admin can't see, nor learn what it's about.
  const { folders } = await call<{ folders: { id: string; myFolder?: boolean }[] }>(editorRequest, 'FolderService/ListFolders', {});
  await call(editorRequest, 'DocumentService/CreateDocument', {
    folderId: folders.find((f) => f.myFolder)!.id,
    input: { name: 'Private', tags: [secret] },
  });
  await makeDocument(request, data, 'Spring review', { tags: [used] });
  const document = await makeDocument(request, data, 'Why refunds rose', { blocks: [text('Refunds rose in December.')] });

  await page.goto(`/documents/${document.id}`);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  const panel = page.getByRole('dialog', { name: 'Settings' });
  const tags = panel.getByRole('combobox', { name: 'Tags' });
  await tags.fill(word);
  await expect(page.getByRole('option', { name: used })).toBeVisible();
  await expect(page.getByRole('option', { name: secret })).toHaveCount(0);
  await page.getByRole('option', { name: used }).click();
  // A new tag, and an old one again in capitals, which is the same tag.
  await tags.fill(`${word}Holidays`);
  await tags.press('Enter');
  await tags.fill(used.toUpperCase());
  await tags.press('Enter');
  await expect(panel.getByText(used, { exact: true })).toHaveCount(1);
  await expect(panel.getByText(used.toUpperCase(), { exact: true })).toHaveCount(0);
  await expect(panel.getByText(`${word}Holidays`, { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Close settings' }).click();
  await expect(panel).toBeHidden();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();

  // They aren't on the page, only in Settings, which says who made it.
  await page.reload();
  await expect(page.getByText('Refunds rose in December.')).toBeVisible();
  await expect(page.getByText(used)).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  const kept = panel.getByRole('group', { name: 'Tags' });
  await expect(kept.getByText(used, { exact: true })).toBeVisible();
  await expect(kept.getByText(`${word}Holidays`, { exact: true })).toBeVisible();
  await expect(panel.getByText(admin.name, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  // Search finds it by a tag, and says that's why.
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const search = page.getByRole('dialog', { name: 'Search' });
  await search.getByRole('combobox', { name: 'Search' }).fill(`${word}holidays`);
  const results = search.getByRole('listbox', { name: 'Results' }).getByRole('option');
  await expect(results).toHaveCount(1);
  await expect(results.first()).toContainText('Why refunds rose');
  await expect(results.first()).toContainText(`Tagged “${word}Holidays”`);
});

test('an AI app writes a document that’s found by its tag, Settings names the app, and it shows the document’s chart', async ({
  page,
  context,
  data,
  request,
}) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const word = madeUpWord();
  const app = await connectAIApp(request, { change: true, name: 'Claude' });
  const made = await app.callTool('create_document', {
    folder_id: data.folder.id,
    input: {
      name: `${word} by region`,
      tags: [`${word}regions`],
      blocks: [
        { text: { markdown: 'Sales by region, this quarter.' } },
        { row: { height: 360, split: 6, figures: [{ chart: { ...chartForApp(data), title: 'Sales by region' } }] } },
      ],
    },
  });
  expect(made.isError, made.content[0]?.text).toBeFalsy();

  // It finds the document again by its tag, which it sees among the tags already used.
  const listed = await app.callTool('list_tags', {});
  expect(listed.content[0]!.text).toContain(`${word}regions`);
  const found = await app.callTool('search', { tags: [`${word}REGIONS`] });
  const { results } = JSON.parse(found.content[0]!.text) as { results: { id: string; name: string }[] };
  expect(results.map((r) => r.name)).toEqual([`${word} by region`]);
  const documentId = results[0]!.id;

  // The document says the app made it, with the person it acted for.
  await page.goto(`/documents/${documentId}`);
  await expect(page.getByText(`By ${admin.name}, with Claude · Last changed`)).toBeVisible();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByText(`${admin.name}, with Claude`)).toBeVisible();
  await page.keyboard.press('Escape');

  // Glint draws its chart in the conversation, and the link opens the document.
  const read = await app.callTool('get_document', { id: documentId });
  const { document } = JSON.parse(read.content[0]!.text) as {
    document: { blocks: { row?: { figures: { chart: { id: string } }[] } }[] };
  };
  const chartId = document.blocks[1]!.row!.figures[0]!.chart.id;
  const shown = await app.callTool('show_document_chart', { document_id: documentId, chart_id: chartId });
  expect(shown.isError, shown.content[0]?.text).toBeFalsy();
  const { text: html } = await app.viewOf('show_document_chart');
  // The conversation is somewhere else than Glint.
  const conversation = await context.newPage();
  const { view, openedLinks } = await showInConversation(conversation, html, shown);
  await expect(view.getByRole('heading', { name: 'Sales by region' })).toBeVisible();
  await expectDrawn(view.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await view.getByRole('button', { name: 'Open in Glint' }).click();
  await expect.poll(openedLinks).toHaveLength(1);
  const [link] = await openedLinks();
  expect(new URL(link!).pathname).toBe(`/documents/${documentId}`);
});

/** The bar sample, as an AI app writes a document's chart: its config as JSON, not text. */
function chartForApp(data: Data) {
  return { connection_id: data.connectionId, sql: samples.bars.sql, config: samples.bars.config };
}
