import type { APIRequestContext } from '@playwright/test';

import { call } from './api.ts';
import { sampleMongo } from './settings.ts';
import { madeUpWord } from './test.ts';

/**
 * Adds a connection to the sample MongoDB, as its reader, waits for its
 * schema, and gives its ID. A new chart starts on the first connection by
 * name, so it's named to come after the SQL ones that other journeys use.
 */
export async function mongoConnection(request: APIRequestContext): Promise<string> {
  const { connection } = await call<{ connection: { id: string } }>(request, 'ConnectionService/CreateConnection', {
    input: {
      name: `Web orders ${madeUpWord()}`,
      kind: 'CONNECTION_KIND_MONGODB',
      mongodb: {
        address: `127.0.0.1:${sampleMongo.port}`,
        username: sampleMongo.username,
        password: sampleMongo.password,
        database: sampleMongo.database,
        tls: 'MONGO_TLS_OFF',
        replicaSet: 'rs0',
      },
    },
  });
  for (const deadline = Date.now() + 10_000; ; ) {
    const { connection: now } = await call<{ connection: { syncState: string; syncError?: string } }>(
      request,
      'ConnectionService/GetConnection',
      { id: connection.id },
    );
    if (now.syncState === 'SYNC_STATE_SUCCEEDED') {
      return connection.id;
    }
    if (now.syncState === 'SYNC_STATE_FAILED' || Date.now() > deadline) {
      throw new Error(`The sample MongoDB didn't sync: ${now.syncState} ${now.syncError ?? ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
