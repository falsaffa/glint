import type { APIRequestContext } from '@playwright/test';

import { call } from './api.ts';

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
