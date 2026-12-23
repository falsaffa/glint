// Runs once, before the tests: signs in the admin, who
// connects the sample database and invites an editor and a viewer.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { request as requests } from '@playwright/test';

import { call, signIn } from './api.ts';
import { adminSession, editor, editorSession, sampleConnection, sampleDatabase, viewer, viewerSession } from './settings.ts';

interface Connection {
  id: string;
  syncState: string;
  syncError?: string;
}

export default async function setup() {
  mkdirSync(dirname(adminSession), { recursive: true });
  const request = await requests.newContext();
  try {
    await signIn(request);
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
