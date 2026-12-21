import { timestampDate } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { connectionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { SyncState, type Connection as ConnectionMessage, type SslMode } from '../../gen/glint/v1/connection_pb';

export interface Connection {
  id: string;
  name: string;
  host: string;
  port: number;
  database: string;
  username: string;
  sslMode: SslMode;
  /** The IANA time zone the data is in, which filters use for days and months. */
  timeZone: string;
  sync: 'syncing' | 'succeeded' | 'failed';
  syncError: string;
  /** Milliseconds since 1970, or null if the schema has never synced. */
  syncedAt: number | null;
}

function toConnection(message: ConnectionMessage): Connection {
  const { id, name, host, port, database, username, sslMode, timeZone, syncState, syncError, syncedAt } = message;
  return {
    id,
    name,
    host,
    port,
    database,
    username,
    sslMode,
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
  error: string | null;
}

const initialState: ConnectionsState = { items: null, error: null };

export const fetchConnections = createAsyncThunk('connections/fetch', async (_: void, api) => {
  try {
    const { connections } = await connectionClient.listConnections({});
    return connections.map(toConnection);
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
      .addCase(fetchConnections.fulfilled, (_state, { payload }) => ({ items: payload, error: null }))
      .addCase(fetchConnections.rejected, (state, { payload }) => {
        state.error = payload as string;
      });
  },
});

export const connectionsReducer = connectionsSlice.reducer;
