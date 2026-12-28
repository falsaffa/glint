import { randomInt, randomUUID } from 'node:crypto';

import type { APIRequestContext, Browser, Page } from '@playwright/test';

import { connectAIApp, showInConversation } from '../support/aiApp.ts';
import { call, signIn } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { mongoConnection } from '../support/mongodb.ts';
import { sampleMongo } from '../support/settings.ts';
import { barColor, expect, lineColor, madeUpWord, samples, test } from '../support/test.ts';

/** The sample database's name, which the form asks for. */
async function connectionName(page: Page, connectionId: string) {
  const { connections } = await call<{ connections: { id: string; name: string }[] }>(
    page.request,
    'ConnectionService/ListConnections',
  );
  return connections.find(({ id }) => id === connectionId)!.name;
}

test('an admin defines a word on the Context page, and AI apps then use it', async ({ page, request, data, problems }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request);
  const word = madeUpWord();
  const other = madeUpWord();
  const ask = async (name: string, args: object) => {
    const result = await app.callTool(name, args);
    expect(result.isError).toBeFalsy();
    return result.content[0]!.text;
  };
  const find = () => ask('find_context', { connection_id: data.connectionId, words: [other] });
  // Nobody has said what it means, and the app is told so.
  expect(JSON.parse(await find())).toMatchObject({ found: [{ word: other, not_defined: true }] });

  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: 'Context' }).click();
  await page.getByRole('link', { name: 'New entry' }).click();
  await page.getByText('Segment', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('combobox', { name: 'Other names' }).fill(other);
  await page.getByRole('textbox', { name: 'Meaning' }).fill('An order that counts, which is one from the North.');
  await page.getByRole('radio', { name: 'Only on some connections' }).check();
  await page.getByRole('button', { name: 'Add a condition' }).click();
  const condition = page.getByRole('group', { name: 'Condition' });
  await condition.getByRole('combobox', { name: 'Connection' }).click();
  await page.getByRole('option', { name: await connectionName(page, data.connectionId), exact: true }).click();
  await condition.getByRole('combobox', { name: 'Table' }).click();
  await page.getByRole('option', { name: 'public.orders' }).click();

  // A condition that doesn't work can't be saved.
  await condition.getByRole('textbox', { name: 'Condition' }).fill("place = 'North'");
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('alert')).toContainText('column "place" does not exist');
  problems.expect(/error response: 400 .*CreateContext$/);

  await condition.getByRole('textbox', { name: 'Condition' }).fill("region = 'North'");
  await condition.getByRole('button', { name: 'Count rows' }).click();
  await expect(condition.getByText('2 of 6 rows match')).toBeVisible();
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('heading', { name: word })).toBeVisible();
  await expect(page.getByLabel('Condition')).toHaveText("region = 'North'");

  // The app finds it by its other name, with its condition.
  const { found } = JSON.parse(await find()) as { found: { entries: { id: string; name: string }[] }[] };
  const [entry] = found[0]!.entries;
  expect(entry!.name).toBe(word);
  expect(await ask('get_context', { ids: [entry!.id] })).toContain("region = 'North'");
  // It's reminded when it leaves the condition out, and not when it's there.
  const hintFor = async (sql: string) => {
    const { context } = JSON.parse(await ask('run_query', { connection_id: data.connectionId, sql })) as {
      context: { name: string; condition_not_found?: boolean }[];
    };
    return context.find(({ name }) => name === word)!;
  };
  expect(await hintFor('SELECT count(*) FROM orders')).toMatchObject({ condition_not_found: true });
  expect(await hintFor("SELECT count(*) FROM orders AS o WHERE o.region='North'")).not.toHaveProperty('condition_not_found');

  // Changing it keeps what it was.
  await page.getByRole('link', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Meaning' }).fill('An order from the North.');
  await page.getByRole('textbox', { name: 'Why it’s changing' }).fill('Fewer words');
  await page.getByRole('button', { name: 'Save changes' }).click();
  const history = page.getByLabel('History');
  await expect(history.getByText('Changed the meaning')).toBeVisible();
  await expect(history.getByText('“Fewer words”')).toBeVisible();
  await expect(history.getByText('It was: An order that counts, which is one from the North.')).toBeVisible();

  await page.getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive entry' }).click();
  await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: word })).toHaveCount(0);
});

test('a segment on MongoDB is a $match on a collection, which AI apps are reminded of', async ({ page, request, problems }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const shop = await mongoConnection(request);
  const app = await connectAIApp(request);
  const ask = async (name: string, args: object) => {
    const result = await app.callTool(name, args);
    expect(result.isError).toBeFalsy();
    return result.content[0]!.text;
  };
  const word = madeUpWord();

  await page.goto('/context/new');
  await page.getByText('Segment', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('textbox', { name: 'Meaning' }).fill('An order whose money went back.');
  await page.getByRole('radio', { name: 'Only on some connections' }).check();
  await page.getByRole('button', { name: 'Add a condition' }).click();
  const condition = page.getByRole('group', { name: 'Condition' });
  await condition.getByRole('combobox', { name: 'Connection' }).click();
  await page.getByRole('option', { name: await connectionName(page, shop), exact: true }).click();
  // It's a collection, and its condition is what goes in $match.
  await condition.getByRole('combobox', { name: 'Collection' }).click();
  await page.getByRole('option', { name: `${sampleMongo.database}.orders`, exact: true }).click();
  await expect(condition.getByText('What goes in $match')).toBeVisible();

  // SQL isn't a condition here.
  await condition.getByRole('textbox', { name: 'Condition' }).fill("status = 'refunded'");
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('alert')).toContainText("Glint couldn't read the condition");
  problems.expect(/error response: 400 .*CreateContext$/);

  await condition.getByRole('textbox', { name: 'Condition' }).fill('{"status": "refunded"}');
  await condition.getByRole('button', { name: 'Count documents' }).click();
  await expect(condition.getByText('16 of 50 documents match')).toBeVisible();
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('heading', { name: word })).toBeVisible();
  await expect(page.getByText(`Documents of ${sampleMongo.database}.orders that match`)).toBeVisible();
  await expect(page.getByLabel('Condition')).toHaveText('{"status": "refunded"}');

  // An AI app is told how the connection's queries are written, and reminded when its pipeline leaves the condition out.
  const { connections } = JSON.parse(await ask('list_connections', {})) as { connections: { id: string; query_format?: string }[] };
  expect(connections.find(({ id }) => id === shop)!.query_format).toContain('aggregation pipeline');
  const hintFor = async (pipeline: object[]) => {
    const { context } = JSON.parse(
      await ask('run_query', { connection_id: shop, query: JSON.stringify({ collection: 'orders', pipeline }) }),
    ) as { context: { name: string; condition_not_found?: boolean }[] };
    return context.find(({ name }) => name === word)!;
  };
  expect(await hintFor([{ $count: 'orders' }])).toMatchObject({ condition_not_found: true });
  expect(await hintFor([{ $match: { status: 'refunded' } }, { $count: 'orders' }])).not.toHaveProperty('condition_not_found');
});

test('an archived entry isn’t used by AI apps until it’s restored, and can be deleted for good', async ({ page, request }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request, { remember: true });
  const word = madeUpWord();
  const isDefined = async () => {
    const { found } = JSON.parse((await app.callTool('find_context', { words: [word] })).content[0]!.text) as { found: { not_defined?: boolean }[] };
    return !found[0]!.not_defined;
  };
  const input = { type: 'CONTEXT_TYPE_GLOSSARY', name: word, meaning: 'A customer who left.', everywhere: true };
  const { entry } = await call<{ entry: { id: string } }>(request, 'ContextService/CreateContext', { input });
  expect(await isDefined()).toBe(true);

  await page.goto(`/context/${entry.id}`);
  await page.getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: 'Why' }).fill('Nobody says it');
  await page.getByRole('dialog').getByRole('button', { name: 'Archive entry' }).click();
  await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible();
  expect(await isDefined()).toBe(false);

  // Its history is still there, and it comes back as it was.
  const openArchived = async (show = 'organization') => {
    await page.goto(`/context?show=${show}`);
    await page.getByRole('button', { name: /^See archived/ }).click();
    await page.getByRole('table', { name: 'Archived' }).getByRole('link', { name: word }).click();
  };
  await openArchived();
  await expect(page.getByRole('alert')).toContainText('Archived by');
  await expect(page.getByLabel('History')).toContainText('“Nobody says it”');
  await page.getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByLabel('History')).toContainText('Restored it');
  expect(await isDefined()).toBe(true);

  await page.getByRole('button', { name: 'Archive' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive entry' }).click();
  await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible();
  await openArchived();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: word })).toHaveCount(0);

  // One's own is archived too, when an app forgets it.
  const saved = await app.callTool('save_context', { input, confirmed: true });
  const own = (JSON.parse(saved.content[0]!.text) as { entry: { id: string } }).entry;
  await app.callTool('forget_context', { id: own.id });
  expect(await isDefined()).toBe(false);
  await openArchived('mine');
  await expect(page.getByRole('button', { name: 'Restore' })).toBeVisible();
});

test('a metric keeps its own copy of a chart, which everyone can find by its words', async ({
  page,
  viewerPage,
  request,
  data,
}) => {
  const word = madeUpWord();
  const chart = await data.chart(`${word} chart`, samples.bars);
  await page.goto('/context/new');
  await page.getByText('Metric', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('textbox', { name: 'Meaning' }).fill('What orders were worth, before refunds.');
  await page.getByRole('radio', { name: 'Everywhere' }).check();
  await page.getByRole('button', { name: 'Copy a saved chart' }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy a saved chart' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: chart.name }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);

  // Its chart can be changed in the chart editor, which comes back to the form.
  await page.getByRole('button', { name: 'Edit chart' }).click();
  await expect(page.getByRole('heading', { name: `Chart for ${word}` })).toBeVisible();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await page.getByRole('button', { name: 'Use this chart' }).click();
  await page.getByRole('checkbox', { name: 'Its periods add up' }).check();
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByText('Applies everywhere')).toBeVisible();
  const address = page.url();

  // The saved chart was only copied.
  await call(request, 'ChartService/DeleteChart', { id: chart.id });
  await page.reload();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);

  // Someone who can't query the database gets its meaning, and not its SQL.
  await viewerPage.goto('/');
  await viewerPage.getByRole('button', { name: 'Search', exact: true }).click();
  await viewerPage.getByRole('combobox', { name: 'Search' }).fill(word);
  await viewerPage.getByRole('option', { name: new RegExp(word) }).click();
  await expect(viewerPage).toHaveURL(address);
  await expect(viewerPage.getByText('What orders were worth, before refunds.')).toBeVisible();
  await expect(viewerPage.getByText(/databases that you can’t query/)).toBeVisible();
  await expect(viewerPage.getByLabel('SQL')).toHaveCount(0);
  await expect(viewerPage.getByRole('link', { name: 'Edit' })).toHaveCount(0);
});

test('an entry keeps its own copies of a chart and a dashboard, which change only inside it', async ({
  page,
  viewerPage,
  request,
  data,
}) => {
  const word = madeUpWord();
  const chart = await data.chart(`${word} chart`, samples.bars);
  const dashboard = await data.dashboard(`${word} dashboard`, { 'By region': samples.bars, 'By month': samples.line }, ['Look at the North.']);
  await page.goto('/context/new');
  await page.getByText('Preference', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('textbox', { name: 'Preference' }).fill('Charts that look like these.');
  await page.getByRole('radio', { name: 'Everywhere' }).check();
  const attach = async (kind: string, name: string) => {
    await page.getByRole('button', { name: `Attach a ${kind}` }).click();
    const dialog = page.getByRole('dialog', { name: `Attach a ${kind}` });
    await dialog.getByText(data.folder.name).click();
    await dialog.getByRole('button', { name }).click();
    await expect(page.getByRole('group', { name, exact: true })).toBeVisible();
  };
  await attach('chart', chart.name);
  await attach('dashboard', dashboard.name);
  await page.getByRole('group', { name: chart.name, exact: true }).getByLabel('What to notice').fill('The colors of the bars');
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByText('Applies everywhere')).toBeVisible();
  const address = page.url();

  // They were only copied, so the entry still has them once the originals are gone.
  await call(request, 'ChartService/DeleteChart', { id: chart.id });
  await call(request, 'DashboardService/DeleteDashboard', { id: dashboard.id });
  await page.reload();
  const attached = page.getByRole('group', { name: 'Attached', exact: true });
  await expect(attached.getByText('The colors of the bars')).toBeVisible();
  await attached.getByRole('link', { name: chart.name }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await expect(page.getByLabel('SQL')).toHaveText(samples.bars.sql);
  await page.getByRole('link', { name: 'Back to the entry' }).click();
  await attached.getByRole('link', { name: dashboard.name }).click();
  await expectDrawn(page.getByRole('region', { name: 'By region' }).getByRole('img'), barColor);
  await expectDrawn(page.getByRole('region', { name: 'By month' }).getByRole('img'), lineColor);
  await expect(page.getByText('Look at the North.')).toBeVisible();

  // The copy changes in the entry's form, and the history says so.
  await page.goto(`${address}/edit`);
  await page.getByRole('button', { name: `Edit dashboard ${dashboard.name}` }).click();
  await page.getByRole('button', { name: 'Remove By month' }).click();
  await page.getByRole('button', { name: 'Edit By region' }).click();
  await page.getByRole('textbox', { name: 'Chart name' }).fill('Orders by region');
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await page.getByRole('button', { name: 'Use this chart' }).click();
  await expectDrawn(page.getByRole('region', { name: 'Orders by region' }).getByRole('img'), barColor);
  await page.getByRole('button', { name: 'Use this dashboard' }).click();
  await expect(page.getByText('Dashboard with Orders by region')).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByLabel('History')).toContainText('Changed the attachments');
  await expect(attached.getByText('Dashboard with Orders by region')).toBeVisible();

  // Someone who can't query the database sees what's there, and not its SQL or results.
  await viewerPage.goto(address);
  await viewerPage.getByRole('group', { name: 'Attached', exact: true }).getByRole('link', { name: dashboard.name }).click();
  await expect(viewerPage.getByRole('region', { name: 'Orders by region' })).toContainText('You can’t query this chart’s database.');
  await expect(viewerPage.getByText('Look at the North.')).toBeVisible();
});

test('an entry keeps its own copy of a document and of the charts it links to, which change only inside it', async ({
  page,
  viewerPage,
  request,
  data,
}) => {
  const word = madeUpWord();
  const linked = await data.chart(`${word} by month`, samples.line);
  const board = await data.dashboard(`${word} board`, { Any: samples.bars });
  const figures = [{ chart: { title: 'By region', connectionId: data.connectionId, sql: samples.bars.sql, config: JSON.stringify(samples.bars.config) } }];
  const { document } = await call<{ document: { id: string } }>(request, 'DocumentService/CreateDocument', {
    folderId: data.folder.id,
    input: {
      name: `${word} guide`,
      description: 'How we read orders.',
      blocks: [
        { text: { markdown: '# Orders\n\nStart with the **North**.' } },
        { row: { height: 360, split: 6, figures } },
        { link: { kind: 'LINK_KIND_CHART', targetId: linked.id } },
        { link: { kind: 'LINK_KIND_DASHBOARD', targetId: board.id } },
      ],
    },
  });
  await page.goto('/context/new');
  await page.getByText('Note', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('textbox', { name: 'Note' }).fill('How we read orders.');
  await page.getByRole('radio', { name: 'Everywhere' }).check();
  await page.getByRole('button', { name: 'Attach a document' }).click();
  const dialog = page.getByRole('dialog', { name: 'Attach a document' });
  await dialog.getByText(data.folder.name).click();
  await dialog.getByRole('button', { name: `${word} guide` }).click();
  await expect(page.getByRole('group', { name: `${word} guide` })).toContainText(`Document with By region, ${word} by month`);
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByText('Applies everywhere')).toBeVisible();
  const address = page.url();

  // The entry has all of it once the originals are gone, but a dashboard is only pointed to, as in any document.
  await call(request, 'DocumentService/DeleteDocument', { id: document.id });
  await call(request, 'ChartService/DeleteChart', { id: linked.id });
  await page.reload();
  const attached = page.getByRole('group', { name: 'Attached', exact: true });
  await attached.getByRole('link', { name: `${word} guide` }).click();
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
  await expect(page.getByText('North', { exact: true })).toBeVisible();
  await expectDrawn(page.getByRole('figure', { name: 'By region' }).getByRole('img'), barColor);
  const copied = page.getByRole('figure', { name: `${word} by month` });
  await copied.scrollIntoViewIfNeeded();
  await expectDrawn(copied.getByRole('img'), lineColor);
  await expect(page.getByText('Linked', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: `${word} board` })).toBeVisible();

  // It's written in the entry's form, where the document editor takes the form's place, and so do its charts.
  await page.goto(`${address}/edit`);
  await page.getByRole('button', { name: `Edit document ${word} guide` }).click();
  const text = page.getByRole('textbox', { name: 'Document text' });
  await text.getByText('Start with the North.').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Then the South.');
  // A chart here is always the entry's own, so none can be linked to.
  await page.locator('.glint-editor-bar').getByRole('button', { name: 'Insert' }).click();
  await expect(page.getByRole('menuitem', { name: 'Link to a dashboard or document…' })).toBeVisible();
  await page.keyboard.press('Escape');
  const region = page.getByRole('figure', { name: 'By region' });
  await region.hover();
  await page.getByRole('button', { name: 'Edit By region' }).click();
  await page.getByRole('textbox', { name: 'Chart name' }).fill('Orders by region');
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await page.getByRole('button', { name: 'Use this chart' }).click();
  await expectDrawn(page.getByRole('figure', { name: 'Orders by region' }).getByRole('img'), barColor);
  await expect(text.getByText('Then the South.')).toBeVisible();
  await page.getByRole('button', { name: 'Use this document' }).click();
  await expect(page.getByText(`Document with Orders by region, ${word} by month`)).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByLabel('History')).toContainText('Changed the attachments');

  // Someone who can't query the database reads the text, and sees which charts there are, but nothing of theirs.
  await viewerPage.goto(address);
  await viewerPage.getByRole('group', { name: 'Attached', exact: true }).getByRole('link', { name: `${word} guide` }).click();
  await expect(viewerPage.getByText('Then the South.')).toBeVisible();
  await expect(viewerPage.getByRole('figure', { name: 'Orders by region' })).toContainText('You can’t query this chart’s database.');
  await expect(viewerPage.getByText('A dashboard you don’t have access to')).toBeVisible();
});

test('an AI app attaches a chart to what it suggests, and an admin opens it before approving', async ({ page, request, data }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request, { remember: true });
  const word = madeUpWord();
  const chart = await data.chart(`${word} chart`, samples.bars);
  const input = { type: 'CONTEXT_TYPE_GLOSSARY', name: word, meaning: 'What orders are worth.', everywhere: true };
  const { entry } = await call<{ entry: { id: string } }>(request, 'ContextService/CreateContext', { input });
  const suggested = await app.callTool('suggest_context', {
    id: entry.id,
    version: 1,
    input: { ...input, attachments: [{ copy_chart_id: chart.id }] },
    reason: 'It shows what we mean.',
  });
  expect(suggested.isError, suggested.content[0]!.text).toBeFalsy();
  await call(request, 'ChartService/DeleteChart', { id: chart.id });

  await page.goto((JSON.parse(suggested.content[0]!.text) as { url: string }).url);
  const attached = page.getByRole('group', { name: `Attached: ${chart.name}` });
  await expect(attached.getByRole('group', { name: 'Now' })).toContainText('None');
  await attached.getByRole('group', { name: 'Suggested' }).getByRole('link', { name: chart.name }).click();
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await page.getByRole('link', { name: 'Back to the suggestion' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/context/${entry.id}$`));
  await expect(page.getByRole('group', { name: 'Attached', exact: true }).getByRole('link', { name: chart.name })).toBeVisible();

  // The app finds what's attached with the entry, and opens it apart.
  const { entries } = JSON.parse((await app.callTool('get_context', { ids: [entry.id] })).content[0]!.text) as {
    entries: { entry: { attachments: { id: string; name: string }[] } }[];
  };
  const [example] = entries[0]!.entry.attachments;
  expect(example!.name).toBe(chart.name);
  const got = await app.callTool('get_context_attachment', { context_id: entry.id, id: example!.id });
  expect(got.content[0]!.text).toContain('sum(amount) AS total');
});

test('a saved chart becomes a metric, and an AI app answers with it and compares its own numbers', async ({
  page,
  request,
  data,
}) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request);
  const ask = async (name: string, args: object) => {
    const result = await app.callTool(name, args);
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
  };
  const word = madeUpWord();
  const sql =
    "SELECT date_trunc('month', ordered_at) AS month, sum(amount) AS total FROM orders WHERE ordered_at >= '2026-01-01' GROUP BY 1 ORDER BY 1";
  const { targets } = await call<{ targets: { target: string }[] }>(request, 'FilterService/FindFilters', {
    connectionId: data.connectionId,
    sql,
  });
  const { chart } = await call<{ chart: { id: string } }>(request, 'ChartService/CreateChart', {
    folderId: data.folder.id,
    input: {
      name: `${word} chart`,
      connectionId: data.connectionId,
      sql,
      config: JSON.stringify({ ...samples.bars.config, x: { column: 'month' } }),
      filters: [{ id: randomUUID(), name: 'Ordered', kind: 'FILTER_KIND_DATE', targets: [targets[0]!.target] }],
    },
  });

  await page.goto(`/browse/${data.folder.id}`);
  await chooseFromMenu(page.getByRole('button', { name: `Actions for ${word} chart` }), 'Make this a metric');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await page.getByRole('textbox', { name: 'Meaning' }).fill('What orders were worth.');
  await page.getByRole('radio', { name: 'Everywhere' }).check();
  await page.getByRole('checkbox', { name: 'Its periods add up' }).check();
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('heading', { name: word })).toBeVisible();
  // The metric has its own copy, which isn't in Browse.
  await call(request, 'ChartService/DeleteChart', { id: chart.id });
  await page.goto(`/browse/${data.folder.id}`);
  await expect(page.getByText('This folder is empty')).toBeVisible();

  const { found } = (await ask('find_context', { words: [word] })) as { found: { entries: { id: string }[] }[] };
  const { id } = found[0]!.entries[0]!;
  // February's orders are worth 390, and all of them 825.
  const answer = await ask('run_metric', { id, compare: [{ at: '2026-02-01', value: '400' }], compare_total: '825' });
  expect(answer).toMatchObject({
    metric: { meaning: 'What orders were worth.', by: 'month', adds_up: true, total: '825' },
    compared: [{ at: '2026-02-01', metric: '390', yours: '400', difference: '10', difference_percent: '2.6' }],
    compared_total: { difference: '0' },
  });
  expect(answer).not.toHaveProperty('not_compared');

  const period = { absolute: { from: { value: '2026-01-01', inclusive: true }, to: { value: '2026-02-12' } } };
  const shown = await app.callTool('show_metric', { id, period });
  const said = JSON.parse(shown.content[0]!.text) as { url: string };
  // February has only its first days, and the app is told so.
  expect(said).toMatchObject({ name: word, metric: { partly_counted: ['2026-02-01'], total: '390' } });
  await page.goto(said.url);
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by month/i }), barColor);
  await expect(page.getByRole('button', { name: /^Ordered: .*2026/ })).toBeVisible();
  await page.getByRole('button', { name: 'Use the chart’s own period for Ordered' }).click();
  await expect(page).not.toHaveURL(/f\./);
  await expectDrawn(page.getByRole('img', { name: /bar chart of total by month/i }), barColor);

  // A conversation isn't one of Glint's pages.
  await page.goto('about:blank');
  const { text: html } = await app.viewOf('show_metric');
  const { view } = await showInConversation(page, html, shown);
  await expectDrawn(view.getByRole('img', { name: /bar chart of total by month/i }), barColor);
});

/** Someone who joins as an Editor, signed in in a browser of their own. */
async function editor(browser: Browser, admin: APIRequestContext) {
  const name = madeUpWord();
  const person = { name, email: `${name}@example.com` };
  const { link } = await call<{ link: string }>(admin, 'SettingsService/CreateInvitation', { ...person, role: 'ROLE_EDITOR' });
  const context = await browser.newContext();
  await signIn(context.request, person, link);
  return { name, page: await context.newPage(), request: context.request, close: () => context.close() };
}

test('an AI app suggests a change, and an admin sees what it does before approving it', async ({ page, request, data }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request, { remember: true });
  const word = madeUpWord();
  // Of its own, so that no other test's charts have it.
  const north = `region = 'North' AND id < ${randomInt(1000, 1e9)}`;
  const segment = (condition: string) => ({ connectionId: data.connectionId, table: 'public.orders', condition });
  const input = { type: 'CONTEXT_TYPE_SEGMENT', name: word, meaning: 'An order from the North.', everywhere: true, segments: [segment(north)] };
  const { entry } = await call<{ entry: { id: string } }>(request, 'ContextService/CreateContext', { input });
  const chart = await data.chart(`${word} chart`, { ...samples.bars, sql: `SELECT region, sum(amount) AS total FROM orders WHERE ${north} GROUP BY 1` });

  const suggested = await app.callTool('suggest_context', {
    id: entry.id,
    version: 1,
    input: {
      type: 'CONTEXT_TYPE_SEGMENT',
      name: word,
      meaning: 'An order from the North or the South.',
      everywhere: true,
      segments: [{ connection_id: data.connectionId, table: 'public.orders', condition: "region IN ('North', 'South')" }],
    },
    reason: 'The South opened this year.',
  });
  expect(suggested.isError, suggested.content[0]!.text).toBeFalsy();
  const { url } = JSON.parse(suggested.content[0]!.text) as { url: string };
  // Another of the admin's apps, which only reads, says what's waiting, and what it would change.
  const reader = await connectAIApp(request);
  const { suggestions } = JSON.parse((await reader.callTool('list_suggestions', {})).content[0]!.text) as {
    suggestions: { id: string; name: string }[];
  };
  const { id } = suggestions.find(({ name }) => name === word)!;
  expect(JSON.parse((await reader.callTool('get_suggestion', { id })).content[0]!.text)).toMatchObject({
    suggestion: { kind: 'SUGGESTION_KIND_CHANGE', reason: 'The South opened this year.' },
    input: { meaning: 'An order from the North or the South.' },
    entry: { entry: { meaning: 'An order from the North.' } },
    url,
  });
  // Nothing has changed, though an admin's own app suggested it.
  await page.goto(`/context/${entry.id}`);
  await expect(page.getByText('An order from the North.')).toBeVisible();
  await page.goto('/context?show=suggestions');
  await page.getByRole('link', { name: `Change ${word}` }).click();
  await expect(page).toHaveURL(url);

  const condition = page.getByRole('group', { name: /^Condition in/ });
  await expect(condition.getByRole('group', { name: 'Now' })).toContainText('2 of 6 rows match');
  await expect(condition.getByRole('group', { name: 'Suggested' })).toContainText("region IN ('North', 'South')");
  await expect(condition.getByRole('group', { name: 'Suggested' })).toContainText(/[3-6] of 6 rows match/);
  await expect(page.getByRole('group', { name: 'Charts with today’s condition' }).getByRole('link')).toHaveText([chart.name]);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`/context/${entry.id}$`));
  await expect(page.getByText('An order from the North or the South.')).toBeVisible();
  await expect(page.getByLabel('History')).toContainText(/Suggested by .+, through /);
  expect((await app.callTool('get_context', { ids: [entry.id] })).content[0]!.text).toContain("region IN ('North', 'South')");
  await call(request, 'ContextService/DeleteContext', { id: entry.id, version: '2' });
});

test('an admin reviews suggestions in their AI app, and everyone sees who decided and how', async ({ page, request, browser }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const someone = await editor(browser, request);
  const word = madeUpWord();
  const input = { type: 'CONTEXT_TYPE_GLOSSARY', name: word, meaning: 'It pays us.', everywhere: true };
  const { entry } = await call<{ entry: { id: string } }>(request, 'ContextService/CreateContext', { input });

  // Glint asks an admin whether an app may do this, and nobody allows it by overlooking it.
  const asks = new URLSearchParams({
    response_type: 'code',
    client_id: 'glint-mcp',
    redirect_uri: 'http://localhost:4199/callback',
    scope: 'read review',
    code_challenge: 'A'.repeat(43),
    code_challenge_method: 'S256',
  });
  await page.goto(`/apps/authorize?${asks.toString()}`);
  await expect(page.getByRole('checkbox', { name: 'Review context for everyone' })).not.toBeChecked();
  await someone.page.goto(`/apps/authorize?${asks.toString()}`);
  await expect(someone.page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await expect(someone.page.getByRole('checkbox', { name: 'Review context for everyone' })).toHaveCount(0);

  const suggest = async (change: object) =>
    (await call<{ id: string }>(someone.request, 'SuggestionService/SuggestContext', { reason: 'Who canceled isn’t one.', ...change })).id;
  const meaning = 'It pays us, and hasn’t canceled.';
  const id = await suggest({ id: entry.id, version: '1', input: { ...input, meaning } });
  const app = await connectAIApp(request, { review: true });
  const ask = async (name: string, args: object) => {
    const result = await app.callTool(name, args);
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
  };
  const { suggestions } = (await ask('list_suggestions', {})) as { suggestions: { id: string; name: string }[] };
  expect(suggestions.find((s) => s.id === id)).toMatchObject({ kind: 'SUGGESTION_KIND_CHANGE', name: word, suggested_by: someone.name });
  expect(await ask('get_suggestion', { id })).toMatchObject({ input: { meaning }, entry: { entry: { meaning: 'It pays us.' } } });

  // It has to say what it showed the admin.
  const wrong = await app.callTool('approve_suggestion', { id, version: 1, shown: { kind: 'SUGGESTION_KIND_CHANGE', name: word, meaning: 'It pays us.' } });
  expect(wrong.isError).toBe(true);
  await ask('approve_suggestion', { id, version: 1, shown: { kind: 'SUGGESTION_KIND_CHANGE', name: word, meaning } });

  // The admin is told of what was done in their name, and the entry's history has it.
  await page.goto('/');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('dialog', { name: 'Notifications' }).getByRole('link', { name: new RegExp(`approved a change to ${word} through`) }).click();
  await expect(page).toHaveURL(new RegExp(`/context/${entry.id}$`));
  await expect(page.getByText(meaning)).toBeVisible();
  await expect(page.getByLabel('History')).toContainText(new RegExp(`Suggested by ${someone.name} · approved by .+, through .+ ·`));

  // Declining gives the reason to whoever suggested it, and approving a removal archives the entry.
  const other = await suggest({ input: { ...input, name: `${word}s` } });
  await ask('decline_suggestion', { id: other, name: `${word}s`, reason: 'It’s one word.' });
  await someone.page.goto(`/context/suggestions/${other}`);
  await expect(someone.page.getByRole('alert')).toContainText(/Declined.*It’s one word\..*, through /);
  const removal = await suggest({ id: entry.id, version: '2', remove: true });
  await ask('approve_suggestion', { id: removal, version: 2, shown: { kind: 'SUGGESTION_KIND_REMOVE', name: word, meaning } });
  await page.goto(`/context/${entry.id}`);
  await expect(page.getByText(/^Archived by .+, through /)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restore' })).toBeVisible();
  await call(request, 'ContextService/DeleteContext', { id: entry.id });
  await someone.close();
});

test('an Editor suggests an entry, and is told that it was declined and why', async ({ page, request, browser }) => {
  const someone = await editor(browser, request);
  const word = madeUpWord();
  await someone.page.goto('/context');
  await someone.page.getByRole('link', { name: 'Suggest an entry' }).click();
  await someone.page.getByRole('textbox', { name: 'Name', exact: true }).fill(word);
  await someone.page.getByRole('textbox', { name: 'Meaning' }).fill('A customer who left.');
  await someone.page.getByRole('radio', { name: 'Everywhere' }).check();
  await someone.page.getByRole('textbox', { name: 'Why' }).fill('Sales says it all the time.');
  await someone.page.getByRole('button', { name: 'Suggest it' }).click();
  await expect(someone.page.getByText('Waiting for an admin')).toBeVisible();

  await page.goto('/');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('dialog', { name: 'Notifications' }).getByRole('link', { name: word }).click();
  await expect(page.getByLabel('Why')).toHaveText('Sales says it all the time.');
  await page.getByRole('button', { name: 'Decline' }).click();
  const dialog = page.getByRole('dialog', { name: 'Decline this suggestion?' });
  await dialog.getByRole('textbox', { name: 'Why' }).fill('We say “churned”.');
  await dialog.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible();

  await someone.page.reload();
  await someone.page.getByRole('button', { name: /^Notifications/ }).click();
  await someone.page.getByRole('dialog', { name: 'Notifications' }).getByRole('link', { name: word }).click();
  await expect(someone.page.getByRole('alert')).toContainText(/Declined.*We say “churned”\./);
  await expect(someone.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await someone.close();
});

test('an AI app keeps what someone says for their next conversation, until everyone gets it', async ({ page, request, browser }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const someone = await editor(browser, request);
  const word = madeUpWord();
  const app = await connectAIApp(someone.request, { remember: true });
  const input = { type: 'CONTEXT_TYPE_GLOSSARY', name: word, meaning: 'A customer who left for 30 days.', everywhere: true };
  const saved = await app.callTool('save_context', { input });
  expect(saved.isError, saved.content[0]!.text).toBeFalsy();

  // The next conversation has it, even in an app that only reads.
  const next = await connectAIApp(someone.request);
  const whatItKnows = async (ai: typeof app) => (await ai.callTool('find_context', { words: [word] })).content[0]!.text;
  expect(await whatItKnows(next)).toContain('"CONTEXT_STATUS_INFERRED"');
  // An admin's own app doesn't, though the admin can read it on the website.
  expect(JSON.parse(await whatItKnows(await connectAIApp(request)))).toMatchObject({ found: [{ word, not_defined: true }] });
  await page.goto('/context?show=everyones');
  await page.getByRole('textbox', { name: 'Search context' }).fill(word);
  await page.getByRole('link', { name: word }).click();
  await expect(page.getByText(`${someone.name}’s own`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);

  await someone.page.goto('/context');
  await someone.page.getByText(/^Mine/).click();
  await someone.page.getByRole('link', { name: word }).click();
  await someone.page.getByRole('button', { name: 'Confirm' }).click();
  await someone.page.getByRole('link', { name: 'Suggest for everyone' }).click();
  await someone.page.getByRole('textbox', { name: 'Why' }).fill('We all say it.');
  await someone.page.getByRole('button', { name: 'Suggest it' }).click();
  await expect(someone.page.getByText('Waiting for an admin')).toBeVisible();
  await page.goto(someone.page.url());
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Applies everywhere')).toBeVisible();

  // It's everyone's now, and no longer their own.
  expect(await whatItKnows(await connectAIApp(request))).toContain('"CONTEXT_STATUS_APPROVED"');
  await someone.page.goto('/context?show=mine');
  await expect(someone.page.getByText('Nothing of your own yet')).toBeVisible();
  await someone.close();
});

test('an admin sees a word that AI apps looked up and didn’t find, and defines it', async ({ page, request, data }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request);
  const words = { defined: madeUpWord(), renamed: madeUpWord(), unneeded: madeUpWord() };
  const lookUp = () => app.callTool('find_context', { connection_id: data.connectionId, words: Object.values(words) });
  await lookUp();
  expect((await lookUp()).isError).toBeFalsy();

  await page.goto('/context');
  await page.getByText(/^Missing \d+$/).click();
  const row = (word: string) => page.getByRole('table', { name: 'Missing' }).getByRole('row', { name: word });
  await expect(row(words.defined)).toContainText('Looked up 2 times by 1 person');
  await row(words.unneeded).getByRole('button', { name: 'not needed' }).click();
  await expect(row(words.unneeded)).toHaveCount(0);

  await row(words.defined).getByRole('link', { name: 'Define' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(words.defined);
  await page.getByText('Segment', { exact: true }).click();
  await page.getByRole('textbox', { name: 'Meaning' }).fill('An order from the South.');
  await page.getByRole('radio', { name: 'Only on some connections' }).check();
  await page.getByRole('button', { name: 'Add a condition' }).click();
  const condition = page.getByRole('group', { name: 'Condition' });
  await condition.getByRole('combobox', { name: 'Table' }).click();
  await page.getByRole('option', { name: 'public.orders' }).click();
  await condition.getByRole('textbox', { name: 'Condition' }).fill("region = 'South'");
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('heading', { name: words.defined })).toBeVisible();

  // The other word means the same. On a phone, the view that's open is the one in sight.
  const window = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/context?show=missing');
  await expect(page.getByText(/^Missing \d+$/)).toBeInViewport({ ratio: 0.9 });
  await page.setViewportSize(window);
  await expect(row(words.renamed)).toBeVisible();
  await expect(row(words.defined)).toHaveCount(0);
  await row(words.renamed).getByRole('button', { name: 'same as' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Definition' }).fill(words.defined);
  await page.getByRole('option', { name: words.defined }).click();
  await dialog.getByRole('button', { name: 'Add the name' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(words.renamed)).toHaveCount(0);
  const { found } = JSON.parse((await lookUp()).content[0]!.text) as { found: { entries?: { id: string; name: string }[] }[] };
  expect(found.map(({ entries = [] }) => entries.map(({ name }) => name))).toEqual([[words.defined], [words.defined], []]);

  // Someone who writes SQL is told what's defined about its tables too.
  const { id } = found[0]!.entries![0]!;
  await page.goto(`/query/${data.connectionId}`);
  const run = async (sql: string) => {
    await page.getByRole('textbox', { name: 'SQL' }).fill(sql);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
  };
  const hint = page.getByRole('note', { name: 'Context for these tables' });
  // Other tests define things about this table too, and only the first few are named.
  await run('SELECT count(*) FROM orders');
  await expect(hint).toContainText(/^Glint didn’t find the conditions? for .+ in this SQL/);
  await call(request, 'ContextService/DeleteContext', { id, version: '2' });
});

test('an admin goes through the missing words in their AI app', async ({ page, request }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request, { remember: true, review: true });
  const ask = async (name: string, args: object) => {
    const result = await app.callTool(name, args);
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
  };
  const words = { defined: madeUpWord(), unneeded: madeUpWord() };
  const missing = async () => {
    const { words: list = [] } = (await ask('list_missing_context', {})) as { words?: { word: string }[] };
    return list.map(({ word }) => word).filter((word) => Object.values(words).some((ours) => ours.toLowerCase() === word.toLowerCase()));
  };
  await ask('find_context', { words: Object.values(words) });
  await ask('find_context', { words: Object.values(words) });
  expect(await missing()).toHaveLength(2);
  await page.goto('/context?show=missing');
  const row = (word: string) => page.getByRole('table', { name: 'Missing' }).getByRole('row', { name: word });
  await expect(row(words.defined)).toBeVisible();
  await expect(row(words.unneeded)).toBeVisible();

  const input = { type: 'CONTEXT_TYPE_GLOSSARY', name: words.defined, meaning: 'It pays us.', everywhere: true };
  const { id } = await ask('suggest_context', { input, reason: 'It was looked up, and nobody has defined it.' });
  const shown = { kind: 'SUGGESTION_KIND_ADD', name: words.defined, meaning: 'It pays us.' };
  const { entry_id: entryId } = await ask('approve_suggestion', { id, shown });
  await ask('dismiss_missing_word', { word: words.unneeded });
  expect(await missing()).toEqual([]);

  await page.goto(`/context/${String(entryId)}`);
  await expect(page.getByRole('heading', { name: words.defined })).toBeVisible();
  await page.goto('/context?show=missing');
  await expect(page.getByRole('heading', { name: 'Context', exact: true })).toBeVisible();
  await expect(page.getByText(/^Missing \d+$/).or(page.getByText('Missing', { exact: true })).first()).toBeVisible();
  await expect(row(words.defined)).toHaveCount(0);
  await expect(row(words.unneeded)).toHaveCount(0);
  await call(request, 'ContextService/DeleteContext', { id: entryId });
});

test('the Context page’s light drifts, but keeps still for anyone who asks for less motion', async ({ page }) => {
  const heading = page.getByRole('heading', { level: 1, name: 'Context', exact: true });
  const place = () =>
    page.locator('.glint-glow-light').evaluate((light) => getComputedStyle(light, '::before').translate);
  await page.goto('/context');
  await expect(heading).toBeVisible();
  const first = await place();
  await expect.poll(place).not.toBe(first);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(heading).toBeVisible();
  expect(await place()).toBe('none');
});
