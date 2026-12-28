import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { schemaClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { TableKind } from '../../gen/glint/v1/schema_pb';

export interface TableName {
  schema: string;
  name: string;
}

export interface SchemaTable extends TableName {
  id: string;
  kind: 'table' | 'view';
  comment: string;
  /** How ClickHouse stores its rows, such as ReplacingMergeTree. Other databases don't say. */
  engine?: string;
  columns: SchemaColumn[];
  foreignKeys: SchemaForeignKey[];
}

export interface SchemaColumn {
  name: string;
  type: string;
  /** Whether it can be null. */
  nullable: boolean;
  primaryKey: boolean;
  comment: string;
  /** For a field of documents, the share of the sampled ones that have it, from 0 to 1. */
  seen?: number;
}

/** Columns of a table that refer to those of another, in the same order. */
export interface SchemaForeignKey {
  name: string;
  columns: string[];
  target: TableName;
  targetColumns: string[];
}

interface SchemaState {
  connectionId: string | null;
  /** Null until loaded. */
  tables: SchemaTable[] | null;
  error: string | null;
}

const initialState: SchemaState = { connectionId: null, tables: null, error: null };

export const fetchSchema = createAsyncThunk('schema/fetch', async (connectionId: string, api) => {
  try {
    const { tables } = await schemaClient.getSchema({ connectionId });
    return tables.map(
      (table): SchemaTable => ({
        id: table.id,
        schema: table.schema,
        name: table.name,
        kind: table.kind === TableKind.VIEW || table.kind === TableKind.MATERIALIZED_VIEW ? 'view' : 'table',
        comment: table.comment,
        engine: table.engine || undefined,
        columns: table.columns.map(({ name, type, nullable, primaryKey, comment, seen }) => ({
          name,
          type,
          nullable,
          primaryKey,
          comment,
          ...(seen !== undefined && { seen }),
        })),
        foreignKeys: table.foreignKeys.map(({ name, columns, targetSchema, targetTable, targetColumns }) => ({
          name,
          columns,
          target: { schema: targetSchema, name: targetTable },
          targetColumns,
        })),
      }),
    );
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

const schemaSlice = createSlice({
  name: 'schema',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchSchema.pending, (state, { meta }) => {
        // Keep showing the current schema while the same one reloads.
        if (state.connectionId !== meta.arg) {
          return { connectionId: meta.arg, tables: null, error: null };
        }
      })
      .addCase(fetchSchema.fulfilled, (state, { meta, payload }) => {
        if (state.connectionId === meta.arg) {
          state.tables = payload;
          state.error = null;
        }
      })
      .addCase(fetchSchema.rejected, (state, { meta, payload }) => {
        if (state.connectionId === meta.arg) {
          state.error = payload as string;
        }
      });
  },
});

export const schemaReducer = schemaSlice.reducer;
