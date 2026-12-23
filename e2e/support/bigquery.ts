import type { APIRequestContext } from '@playwright/test';

import { call } from './api.ts';
import { bigQueryURL } from './settings.ts';
import { madeUpWord } from './test.ts';

/** Adds a connection to the stand-in for BigQuery, waits for its schema, and gives its ID. */
export async function bigQueryConnection(request: APIRequestContext): Promise<string> {
  const serviceAccountKey = await (await request.get(`${bigQueryURL}/key`)).text();
  const { connection } = await call<{ connection: { id: string } }>(request, 'ConnectionService/CreateConnection', {
    input: { name: `Warehouse ${madeUpWord()}`, kind: 'CONNECTION_KIND_BIGQUERY', bigquery: { serviceAccountKey } },
  });
  for (const deadline = Date.now() + 10_000; ; ) {
    const { connection: now } = await call<{ connection: { syncState: string } }>(
      request,
      'ConnectionService/GetConnection',
      { id: connection.id },
    );
    if (now.syncState === 'SYNC_STATE_SUCCEEDED') {
      return connection.id;
    }
    if (now.syncState === 'SYNC_STATE_FAILED' || Date.now() > deadline) {
      throw new Error(`The stand-in for BigQuery didn't sync: ${now.syncState}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
