// Runs once, before the tests: sets up Glint with its setup link in a real
// browser, which makes the admin, who connects the sample database and invites
// an editor and a viewer.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { chromium, request as requests } from '@playwright/test';

import { call, signIn } from './api.ts';
import { client } from './pocketid.ts';
import {
  admin,
  adminSession,
  editor,
  editorSession,
  glintBinary,
  glintEnvironment,
  glintURL,
  sampleConnection,
  sampleDatabase,
  viewer,
  viewerSession,
} from './settings.ts';

/** Sets up Glint as whoever installed it would: the command prints the link, and they open it. */
async function setUpGlint() {
  const printed = execFileSync(glintBinary, ['setup-link'], { env: glintEnvironment(client), encoding: 'utf8' });
  const link = printed.match(/http\S+\/setup\/\S+/)?.[0];
  if (!link) {
    throw new Error(`glint setup-link printed no link: ${printed}`);
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL: glintURL });
    await page.goto(link);
    await page.getByRole('link', { name: 'Continue with PocketID' }).click();
    await page.getByRole('link', { name: `Continue as ${admin.name}` }).click();
    await page.getByRole('link', { name: 'Browse' }).waitFor();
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
