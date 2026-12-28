import type { APIRequestContext } from '@playwright/test';

import { call } from './api.ts';
import { waitForSchema } from './schema.ts';
import { clickHouse } from './settings.ts';

/** Adds a connection to the test ClickHouse, waits for its schema, and gives its ID. */
export async function clickHouseConnection(request: APIRequestContext, name: string): Promise<string> {
  const { connection } = await call<{ connection: { id: string } }>(request, 'ConnectionService/CreateConnection', {
    input: { ...clickHouse, name, kind: 'CONNECTION_KIND_CLICKHOUSE', sslMode: 'SSL_MODE_DISABLE' },
  });
  await waitForSchema(request, connection.id);
  return connection.id;
}
