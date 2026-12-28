import { createHash, randomBytes } from 'node:crypto';

import type { APIRequestContext } from '@playwright/test';

import { connectAIApp } from '../support/aiApp.ts';
import { call } from '../support/api.ts';
import { chooseFromMenu } from '../support/menu.ts';
import { waitForSchema } from '../support/schema.ts';
import { admin, clickHouse, glintURL, mcpPort } from '../support/settings.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

/** Where the AI app, Glint's own MCP client, waits for its code. Nothing listens there: the test catches it. */
const callback = 'http://localhost:4199/callback';
const mcp = `http://localhost:${mcpPort}/mcp`;
/** The same MCP on the website's port, for a Glint with only one public port. */
const mcpOnWebsite = `${glintURL}/mcp`;

/** Asks the MCP who it's talking to, as an AI app does first. */
function startMCP(request: APIRequestContext, token: string, address = mcp, name = 'e2e') {
  return request.post(address, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream' },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } },
    },
  });
}

test('an AI app is approved in Glint, works for the person, and stops when they disconnect it', async ({
  page,
  browser,
  request,
  problems,
}) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });

  // The app finds Glint from the MCP's address.
  const metadata = await request.get(`${glintURL}/.well-known/oauth-authorization-server`);
  expect(metadata.ok()).toBe(true);
  const { authorization_endpoint: authorizeURL, token_endpoint: tokenURL } = (await metadata.json()) as {
    authorization_endpoint: string;
    token_endpoint: string;
  };

  // It opens Glint in a browser that isn't signed in.
  const verifier = randomBytes(32).toString('base64url');
  const authorize = new URL(authorizeURL);
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: 'glint-mcp',
    redirect_uri: callback,
    scope: 'read change',
    state: 'the-state',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    resource: mcp,
  })) {
    authorize.searchParams.set(name, value);
  }
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  problems.watch(context);
  const theirs = await context.newPage();
  let code = '';
  await theirs.route(`${callback}**`, async (route) => {
    const back = new URL(route.request().url());
    expect(back.searchParams.get('state')).toBe('the-state');
    code = back.searchParams.get('code') ?? '';
    await route.fulfill({ contentType: 'text/plain', body: 'You can close this window.' });
  });
  await theirs.goto(authorize.href);

  // They sign in, and come back to what the app asked.
  await theirs.getByRole('link', { name: 'Sign in with Acme SSO' }).click();
  // Before they sign in, Glint asks who they are.
  problems.expect(/error response: 401 .*(GetCurrentUser|GetChartColors)$/);
  await expect(theirs.getByRole('link', { name: /^Continue as/ })).toBeVisible();
  const provider = new URL(theirs.url());
  provider.searchParams.set('email', admin.email);
  provider.searchParams.set('name', admin.name);
  await theirs.goto(provider.href);
  await expect(theirs.getByRole('heading', { name: 'Allow Local AI app to use Glint?' })).toBeVisible();
  await expect(theirs.getByRole('checkbox', { name: 'Make changes' })).toBeChecked();
  await theirs.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(theirs.getByText('You can close this window.')).toBeVisible();
  // Glint sends them back to the app, with its code.
  problems.expect(/request to another address: http:\/\/localhost:4199\/callback\?/);
  expect(code).not.toBe('');
  await context.close();

  // The app trades the code for tokens, and the MCP lets it in.
  const tokens = await request.post(tokenURL, {
    form: { grant_type: 'authorization_code', code, redirect_uri: callback, client_id: 'glint-mcp', code_verifier: verifier },
  });
  expect(tokens.ok()).toBe(true);
  const { access_token: token } = (await tokens.json()) as { access_token: string };
  // Of its own, since other tests connect apps of this admin's too.
  const name = `Coder ${randomBytes(4).toString('hex')}`;
  expect((await startMCP(request, token, mcp, name)).ok()).toBe(true);
  const onWebsite = await startMCP(request, token, mcpOnWebsite, name);
  expect(onWebsite.ok()).toBe(true);
  expect(await onWebsite.json()).toMatchObject({ result: { serverInfo: { name: 'glint' } } });

  // The menu for connecting apps has it, by the name it gave itself, with what it wasn't allowed.
  await page.goto('/');
  await chooseFromMenu(page.getByRole('button', { name: new RegExp(admin.name) }), 'Connect AI apps (MCP)');
  const listed = page.getByRole('dialog').getByRole('row', { name });
  await expect(listed).toContainText('Can’t remember');
  await expect(listed).not.toContainText('Can’t make changes');
  await listed.getByRole('button', { name: 'Disconnect…' }).click();
  // Escape closes only the question.
  await expect(page.getByRole('dialog', { name: `Disconnect ${name}?` })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: `Disconnect ${name}?` })).toHaveCount(0);
  await expect(listed).toBeVisible();

  // On their Account page, they see it too, and disconnect it.
  await page.goto('/');
  await chooseFromMenu(page.getByRole('button', { name: new RegExp(admin.name) }), 'Account');
  const apps = page.getByRole('table', { name: 'Connected apps' });
  const row = apps.getByRole('row', { name });
  await expect(row.getByText('Read and make changes')).toBeVisible();
  await row.getByRole('button', { name: 'Disconnect…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(row).toHaveCount(0);

  // At once, the app can't use Glint.
  expect((await startMCP(request, token)).status()).toBe(401);
  expect((await startMCP(request, token, mcpOnWebsite)).status()).toBe(401);
});

test('an AI app adds a ClickHouse connection and queries it, but can’t change or delete it', async ({ request }) => {
  await call(request, 'SettingsService/UpdateAiSettings', { settings: { mcpEnabled: true } });
  const app = await connectAIApp(request, { change: true });
  const ask = async (name: string, args: object) => {
    const result = await app.callTool(name, args);
    expect(result.isError, result.content[0]!.text).toBeFalsy();
    return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
  };
  const input = { ...clickHouse, name: `Shop events ${madeUpWord()}`, kind: 'CONNECTION_KIND_CLICKHOUSE', ssl_mode: 'SSL_MODE_DISABLE' };
  const added = await ask('create_connection', { input });
  const { id } = added.connection as { id: string };
  expect(JSON.stringify(added)).not.toContain('password');
  await waitForSchema(request, id);

  // It's told what's different about ClickHouse, along with the tables.
  const schema = await ask('get_schema', { connection_id: id, tables: ['orders'] });
  expect(schema).toMatchObject({ tables: [{ name: 'orders', engine: 'ReplacingMergeTree' }] });
  expect(schema.sql_notes).toContain('FROM orders AS o FINAL');
  const sql = "SELECT count() AS orders FROM orders AS o FINAL WHERE status = 'paid'";
  expect(JSON.stringify(await ask('run_query', { connection_id: id, sql }))).toContain('67');

  for (const name of ['update_connection', 'delete_connection']) {
    await expect(app.callTool(name, { id, input })).rejects.toThrow(/unknown tool/i);
  }
  const { connection } = await call<{ connection: { name: string } }>(request, 'ConnectionService/GetConnection', { id });
  expect(connection.name).toBe(input.name);
});
