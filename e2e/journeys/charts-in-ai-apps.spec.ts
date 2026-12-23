import type { APIRequestContext } from '@playwright/test';

import { connectAIApp, showInConversation } from '../support/aiApp.ts';
import { call } from '../support/api.ts';
import { expectDrawn } from '../support/chart.ts';
import { editorSession, sampleDatabase } from '../support/settings.ts';
import { barColor, expect, madeUpWord, samples, test } from '../support/test.ts';

test.beforeEach(({ request }) => call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } }));

/** The sample database again, as a connection that the editor can query. */
async function connectionFor(admin: APIRequestContext, editor: APIRequestContext) {
  const { user } = await call<{ user: { id: string } }>(editor, 'SessionService/GetCurrentUser');
  const { connection } = await call<{ connection: { id: string } }>(admin, 'ConnectionService/CreateConnection', {
    input: { name: `Shop ${madeUpWord()}`, ...sampleDatabase, sslMode: 'SSL_MODE_DISABLE', timeZone: 'UTC' },
  });
  await call(admin, 'ConnectionService/SetConnectionGrants', { connectionId: connection.id, principals: [{ userId: user.id }] });
  return connection.id;
}

// The app is the editor's, so that the admin's own list of connected apps stays as other tests expect.
test('an AI app shows a new chart in the conversation, and its link opens it in Glint', async ({
  page,
  browser,
  request,
  editorRequest,
  viewerPage,
  problems,
}) => {
  const connectionId = await connectionFor(request, editorRequest);
  const app = await connectAIApp(editorRequest);
  const { sql, config } = samples.bars;
  const name = 'Sales by region';
  const result = await app.callTool('show_new_chart', { name, connection_id: connectionId, sql, config });
  expect(result.isError).toBeFalsy();

  // The page draws under the strictest rules an app has, with nothing but what it was given.
  const { text: html, mimeType } = await app.viewOf('show_new_chart');
  expect(mimeType).toBe('text/html;profile=mcp-app');
  const { view, openedLinks } = await showInConversation(page, html, result);
  await expect(view.getByRole('heading', { name })).toBeVisible();
  await expectDrawn(view.getByRole('img', { name: /bar chart of total by region/i }), barColor);

  await view.getByRole('button', { name: 'Open in Glint' }).click();
  await expect.poll(openedLinks).toHaveLength(1);
  const [link] = await openedLinks();
  // An app that can't show the chart has the same link to give.
  expect(result.content[0]!.text).toContain(link);

  // It opens for the person the app showed it to, ready to save.
  const context = await browser.newContext({ storageState: editorSession });
  problems.watch(context);
  const theirs = await context.newPage();
  await theirs.goto(link!);
  await expectDrawn(theirs.getByRole('img', { name: /bar chart of total by region/i }), barColor);
  await expect(theirs.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await context.close();

  // It doesn't for anyone else.
  await viewerPage.goto(link!);
  await expect(viewerPage.getByText('This link doesn\'t open a chart.', { exact: false })).toBeVisible();
  problems.expect(/error response: 404 .*GetShownChart$/);
});

test('an AI app shows a saved chart with its lines from Analyze, in the dark', async ({ page, request, editorRequest }) => {
  const { folders } = await call<{ folders: { id: string; myFolder?: boolean }[] }>(editorRequest, 'FolderService/ListFolders');
  const { sql, config } = samples.daily;
  const { chart } = await call<{ chart: { id: string } }>(editorRequest, 'ChartService/CreateChart', {
    folderId: folders.find(({ myFolder }) => myFolder)!.id,
    input: {
      name: 'Daily sales',
      connectionId: await connectionFor(request, editorRequest),
      sql,
      config: JSON.stringify({ ...config, analysis: { series: 0, show: ['range', 'average'] } }),
    },
  });
  const app = await connectAIApp(editorRequest);
  const result = await app.callTool('show_chart', { chart_id: chart.id });
  const { text: html } = await app.viewOf('show_chart');
  const { view } = await showInConversation(page, html, result, 'dark');

  // The sandbox can't run the analysis, so the lines are from the server's answer.
  await expectDrawn(view.getByRole('img', { name: /It shows the expected range and average/ }), barColor);
  await expect(view.getByText(/aren’t shown/)).toHaveCount(0);
  await expect(view.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
  await call(editorRequest, 'ChartService/DeleteChart', { id: chart.id });
});
