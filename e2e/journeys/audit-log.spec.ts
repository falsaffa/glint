import type { APIRequestContext, Page } from '@playwright/test';

import { connectAIApp } from '../support/aiApp.ts';
import { call, signIn } from '../support/api.ts';
import { admin, editor, sampleDatabase, viewer } from '../support/settings.ts';
import { expect, madeUpWord, samples, test } from '../support/test.ts';

// Its options are the whole organization's, so these never run at the same time. Only they change them.
const alone = { lock: 'audit log options' };

const usual = { enabled: true, recordQueries: false, keepDays: 30 };
const setOptions = (request: APIRequestContext, options: Partial<typeof usual>) =>
  call(request, 'AuditService/UpdateAuditSettings', { settings: { ...usual, ...options } });

test.afterEach(async ({ request }) => {
  await setOptions(request, {});
});

/** The entries that say something. Other tests' are there too, so it's something only this test says. */
const entries = (page: Page, text: RegExp | string) => page.getByRole('listitem').filter({ hasText: text }).getByRole('button');

/** Finds what one person did, and what others did to them. */
async function choosePerson(page: Page, person: { name: string; email: string }) {
  await page.getByRole('combobox', { name: 'Who' }).click();
  await page.getByRole('option', { name: person.email }).click();
  await expect(page).toHaveURL(/who=/);
}

test('an admin turns on recording queries, and finds what someone looked for', alone, async ({ page, browser, request, editorRequest, problems }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  // The sample database again, as a connection that the editor can query.
  const { user } = await call<{ user: { id: string } }>(editorRequest, 'SessionService/GetCurrentUser');
  const shop = `Shop ${madeUpWord()}`;
  const { connection } = await call<{ connection: { id: string } }>(request, 'ConnectionService/CreateConnection', {
    input: { name: shop, ...sampleDatabase, sslMode: 'SSL_MODE_DISABLE', timeZone: 'UTC' },
  });
  await call(request, 'ConnectionService/SetConnectionGrants', { connectionId: connection.id, principals: [{ userId: user.id }] });

  await page.goto('/settings/audit-log');
  await expect(page.getByText('Queries aren’t recorded.')).toBeVisible();
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  const options = page.getByRole('dialog', { name: 'Audit log options' });
  await options.getByRole('switch', { name: /^Record every query/ }).click();
  await options.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Recording activity and every query. Kept for 30 days.')).toBeVisible();

  // The editor is told, quietly, and runs a query.
  const context = await browser.newContext({ storageState: await editorRequest.storageState() });
  problems.watch(context);
  const editorPage = await context.newPage();
  await editorPage.goto(`/query/${connection.id}`);
  const secret = madeUpWord();
  await editorPage.getByRole('button', { name: 'Admins can see the queries you run' }).hover();
  await expect(editorPage.getByRole('tooltip')).toHaveText('Admins can see the queries you run');
  await editorPage.getByRole('textbox', { name: 'SQL' }).fill(`SELECT region AS ${secret} FROM orders WHERE region = 'North'`);
  const ran = editorPage.waitForResponse('**/glint.v1.QueryService/RunQuery');
  await editorPage.getByRole('button', { name: 'Run', exact: true }).click();
  await (await ran).finished();
  // And another through an AI app.
  const app = await connectAIApp(editorRequest);
  await app.callTool('run_query', { connection_id: connection.id, sql: `SELECT 1 AS ${secret}` });

  await choosePerson(page, editor);
  await page.getByRole('searchbox', { name: 'Search the audit log' }).fill(secret);
  const found = entries(page, `${editor.name} ran a query on ${shop}`);
  await expect(found).toHaveCount(2);
  await expect(found.first()).toContainText('with MCP');
  await found.last().click();
  await expect(page.getByLabel('SQL')).toContainText(`SELECT region AS ${secret} FROM orders WHERE region = 'North'`);
  await expect(page.getByText(/^Chrome on /)).toBeVisible();
  await expect(page.getByText(/^\d+ rows? in \d+ ms$/)).toBeVisible();

  // The address keeps it all, to send to another admin.
  await page.reload();
  await expect(found).toHaveCount(2);
  await context.close();
});

test('an admin finds what was shared with someone, and whether they opened it', alone, async ({ page, data, request, viewerPage }) => {
  const dashboard = await data.dashboard(`Payroll ${madeUpWord()}`, { 'By region': samples.bars });
  const { user } = await call<{ user: { id: string } }>(viewerPage.request, 'SessionService/GetCurrentUser');
  await call(request, 'DashboardService/SetDashboardGrants', {
    dashboardId: dashboard.id,
    grants: [{ principal: { userId: user.id }, level: 'FOLDER_ACCESS_VIEWER' }],
  });
  await viewerPage.goto(`/dashboards/${dashboard.id}`);
  await expect(viewerPage.getByRole('region', { name: 'By region' }).getByRole('img')).toBeVisible();

  await page.goto('/settings/audit-log');
  await choosePerson(page, viewer);
  const about = entries(page, dashboard.name);
  await expect(about).toHaveText([new RegExp(`${viewer.name} opened the dashboard ${dashboard.name}`)]);
  await page.getByRole('switch', { name: `Include what others did to ${viewer.name}` }).click();
  await expect(about).toHaveText([
    new RegExp(`${viewer.name} opened the dashboard ${dashboard.name}`),
    new RegExp(`${admin.name} shared the dashboard ${dashboard.name} with ${viewer.name}`),
  ]);
  await about.last().press('Enter');
  await page.getByRole('link', { name: `Open ${dashboard.name}` }).click();
  await expect(page).toHaveURL(`/dashboards/${dashboard.id}`);
});

test('turning the log off stops it, says who did, and tells the other admins', alone, async ({ page, data, request, playwright }) => {
  const colleague = { name: madeUpWord(), email: `${madeUpWord()}@example.com` };
  const theirs = await playwright.request.newContext();
  const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...colleague, role: 'ROLE_ADMIN' });
  await signIn(theirs, colleague, link);

  await setOptions(theirs, { enabled: false });
  const unseen = await data.subfolder(madeUpWord());
  await setOptions(theirs, { enabled: true });
  const seen = await data.subfolder(madeUpWord());

  // The bell leads to the log.
  await page.goto('/');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await page.getByRole('link', { name: `${colleague.name} turned off the audit log` }).click();
  await expect(page).toHaveURL('/settings/audit-log');
  await expect(entries(page, `${colleague.name} turned off the audit log`)).toBeVisible();
  await expect(entries(page, `${colleague.name} turned on the audit log`)).toBeVisible();
  await expect(entries(page, seen.name)).toBeVisible();
  await expect(entries(page, unseen.name)).toHaveCount(0);

  const { user } = await call<{ user: { id: string } }>(theirs, 'SessionService/GetCurrentUser');
  await call(request, 'SettingsService/DeactivateUser', { id: user.id });
  await theirs.dispose();
});
