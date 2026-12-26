// Runs once, before the tests: sets up Glint with its setup link in a real
// browser, which makes the admin with a passkey. She adds the identity provider
// in Settings › Sign-in and links her account there, then connects the sample
// database and invites an editor and a viewer.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { chromium, expect, request as requests } from '@playwright/test';

import { call, signIn } from './api.ts';
import { chooseFromMenu } from './menu.ts';
import { addPasskeyDevice } from './passkeys.ts';
import { client } from './provider.ts';
import {
  admin,
  adminSession,
  editor,
  editorSession,
  glintBinary,
  glintEnvironment,
  glintURL,
  identityProvider,
  sampleConnection,
  sampleDatabase,
  viewer,
  viewerSession,
} from './settings.ts';

/** Sets up Glint as whoever installed it would: the command prints the link, and they open it. */
async function setUpGlint() {
  const printed = execFileSync(glintBinary, ['setup-link'], { env: glintEnvironment(), encoding: 'utf8' });
  const link = printed.match(/http\S+\/setup\/\S+/)?.[0];
  if (!link) {
    throw new Error(`glint setup-link printed no link: ${printed}`);
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: glintURL });
    await addPasskeyDevice(page);
    // A new Glint has no identity provider, so she makes a passkey.
    await page.goto(link);
    await page.getByRole('textbox', { name: 'Name' }).fill(admin.name);
    await page.getByRole('textbox', { name: 'Email' }).fill(admin.email);
    await page.getByRole('button', { name: 'Create a passkey' }).click();
    await page.getByRole('link', { name: 'Browse' }).waitFor();

    // She adds the company's identity provider.
    await page.goto('/settings/sign-in');
    await page.getByRole('button', { name: 'Add an identity provider' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add an identity provider' });
    await dialog.getByRole('textbox', { name: 'Name' }).fill(identityProvider.name);
    await expect(dialog.getByLabel('Callback')).toHaveText(`${glintURL}/auth/oidc/${identityProvider.id}/callback`);
    await dialog.getByRole('textbox', { name: 'Issuer' }).fill(identityProvider.issuer);
    await dialog.getByRole('textbox', { name: 'Client ID' }).fill(client.id);
    await dialog.getByLabel('Client secret').fill(client.secret);
    await dialog.getByRole('button', { name: 'Add provider' }).click();
    await expect(page.getByRole('row', { name: new RegExp(identityProvider.name) }).getByText('On', { exact: true })).toBeVisible();

    // And links her own account there, to sign in with it too.
    await chooseFromMenu(page.getByRole('button', { name: new RegExp(admin.name) }), 'Account');
    await page.getByRole('button', { name: `Link your ${identityProvider.name} account` }).click();
    await page.getByRole('link', { name: `Continue as ${admin.name}` }).click();
    await expect(page.getByText(`${admin.email} · last used`, { exact: false })).toBeVisible();
    await page.context().storageState({ path: adminSession });
  } finally {
    await browser.close();
  }
}

interface Connection {
  id: string;
  syncState: string;
  syncError?: string;
}

export default async function setup() {
  mkdirSync(dirname(adminSession), { recursive: true });
  await setUpGlint();
  const request = await requests.newContext({ storageState: adminSession });
  try {
    const { connection } = await call<{ connection: Connection }>(request, 'ConnectionService/CreateConnection', {
      input: {
        name: 'Sample shop',
        ...sampleDatabase,
        sslMode: 'SSL_MODE_DISABLE',
        timeZone: 'UTC',
      },
    });
    const deadline = Date.now() + 30_000;
    for (let now = connection; now.syncState !== 'SYNC_STATE_SUCCEEDED'; ) {
      if (now.syncState === 'SYNC_STATE_FAILED' || Date.now() > deadline) {
        throw new Error(`The sample database didn't sync: ${now.syncState} ${now.syncError ?? ''}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      ({ connection: now } = await call<{ connection: Connection }>(request, 'ConnectionService/GetConnection', {
        id: connection.id,
      }));
    }
    writeFileSync(sampleConnection, JSON.stringify({ id: connection.id }));
    await request.storageState({ path: adminSession });

    for (const [person, role, path] of [
      [editor, 'ROLE_EDITOR', editorSession],
      [viewer, 'ROLE_VIEWER', viewerSession],
    ] as const) {
      const { link } = await call<{ link: string }>(request, 'SettingsService/CreateInvitation', { ...person, role });
      const theirs = await requests.newContext();
      await signIn(theirs, person, link);
      await theirs.storageState({ path });
      await theirs.dispose();
    }
  } finally {
    await request.dispose();
  }
}
