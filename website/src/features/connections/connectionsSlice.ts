import { timestampDate } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { connectionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { ConnectionKind, SyncState, type Connection as ConnectionMessage, type SslMode } from '../../gen/glint/v1/connection_pb';

export interface Connection {
  id: string;
  name: string;
  kind: 'postgres' | 'bigquery' | 'clickhouse';
  /** From here to queriesAtOnce, BigQuery has none of these. */
  host: string;
  port: number;
  database: string;
  username: string;
  sslMode: SslMode;
  /** The most queries Glint runs at once. Zero for BigQuery, which has no such limit. */
  queriesAtOnce: number;
  /** Set for BigQuery. */
  bigquery: { project: string; serviceAccount: string; /** Zero means no limit. */ maxQueryBytes: number } | null;
  /** The IANA time zone the data is in, which filters use for days and months. */
  timeZone: string;
  sync: 'syncing' | 'succeeded' | 'failed';
  syncError: string;
  /** Milliseconds since 1970, or null if the schema has never synced. */
  syncedAt: number | null;
}

function kindOf(kind: ConnectionKind): Connection['kind'] {
  switch (kind) {
    case ConnectionKind.BIGQUERY:
      return 'bigquery';
    case ConnectionKind.CLICKHOUSE:
      return 'clickhouse';
    default:
      return 'postgres';
  }
}

function toConnection(message: ConnectionMessage): Connection {
  const { id, name, host, port, database, username, sslMode, timeZone, syncState, syncError, syncedAt } = message;
  const { kind, bigquery, queriesAtOnce } = message;
  return {
    id,
    name,
    kind: kindOf(kind),
    host,
    port,
    database,
    username,
    sslMode,
    queriesAtOnce,
    bigquery: bigquery
      ? {
          project: bigquery.project,
          serviceAccount: bigquery.serviceAccount,
          maxQueryBytes: Number(bigquery.maxQueryBytes),
        }
      : null,
    timeZone,
    sync:
      syncState === SyncState.SUCCEEDED
        ? 'succeeded'
        : syncState === SyncState.FAILED
          ? 'failed'
          : 'syncing',
    syncError,
    syncedAt: syncedAt ? timestampDate(syncedAt).getTime() : null,
  };
}

interface ConnectionsState {
  /** Null until the first load. */
  items: Connection[] | null;
  /** Whether the audit log keeps the SQL that people run. */
  queriesRecorded: boolean;
  error: string | null;
}

const initialState: ConnectionsState = { items: null, queriesRecorded: false, error: null };

export const fetchConnections = createAsyncThunk('connections/fetch', async (_: void, api) => {
  try {
    const { connections, queriesRecorded } = await connectionClient.listConnections({});
    return { items: connections.map(toConnection), queriesRecorded };
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

const connectionsSlice = createSlice({
  name: 'connections',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchConnections.fulfilled, (_state, { payload }) => ({ ...payload, error: null }))
      .addCase(fetchConnections.rejected, (state, { payload }) => {
        state.error = payload as string;
      });
  },
});

export const connectionsReducer = connectionsSlice.reducer;
