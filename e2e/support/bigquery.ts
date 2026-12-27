import type { APIRequestContext } from '@playwright/test';

import { call } from './api.ts';
import { waitForSchema } from './schema.ts';
import { bigQueryURL } from './settings.ts';
import { madeUpWord } from './test.ts';

/** Adds a connection to the stand-in for BigQuery, waits for its schema, and gives its ID. */
export async function bigQueryConnection(request: APIRequestContext): Promise<string> {
  const serviceAccountKey = await (await request.get(`${bigQueryURL}/key`)).text();
  const { connection } = await call<{ connection: { id: string } }>(request, 'ConnectionService/CreateConnection', {
    input: { name: `Warehouse ${madeUpWord()}`, kind: 'CONNECTION_KIND_BIGQUERY', bigquery: { serviceAccountKey } },
  });
  await waitForSchema(request, connection.id);
  return connection.id;
}
