import type { APIRequestContext } from '@playwright/test';

import { call } from './api.ts';
import { relatedDatabase, type sampleDatabase } from './settings.ts';

/** Waits until Glint has read a connection's schema. */
export async function waitForSchema(request: APIRequestContext, id: string): Promise<void> {
  for (const deadline = Date.now() + 10_000; ; ) {
    const { connection } = await call<{ connection: { syncState: string; syncError?: string } }>(
      request,
      'ConnectionService/GetConnection',
      { id },
    );
    if (connection.syncState === 'SYNC_STATE_SUCCEEDED') {
      return;
    }
    if (connection.syncState === 'SYNC_STATE_FAILED' || Date.now() > deadline) {
      throw new Error(`The schema didn't sync: ${connection.syncState} ${connection.syncError ?? ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Adds a connection to a database whose tables refer to each other, waits for its schema, and gives its ID. */
export async function relatedConnection(
  request: APIRequestContext,
  name: string,
  database: typeof sampleDatabase = relatedDatabase,
): Promise<string> {
  const { connection } = await call<{ connection: { id: string } }>(request, 'ConnectionService/CreateConnection', {
    input: { ...database, name, sslMode: 'SSL_MODE_DISABLE' },
  });
  await waitForSchema(request, connection.id);
  return connection.id;
}
