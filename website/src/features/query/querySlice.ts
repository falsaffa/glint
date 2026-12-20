import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { ChartDraft } from '../../charts/draft';

export interface QueryResult {
  columns: { name: string; type: string }[];
  /** Values as Postgres prints them. Null means NULL. */
  rows: (string | null)[][];
  truncated: boolean;
  durationMs: number;
}

export interface QueryFailure {
  message: string;
  detail: string;
  hint: string;
  /** The line and column of the problem, if the database reported one. */
  at: { line: number; column: number } | null;
}

type Outcome =
  | { kind: 'result'; /** Identifies the run that produced it. */ id: string; result: QueryResult }
  | { kind: 'failure'; failure: QueryFailure }
  | { kind: 'cancelled' };

export type ResultView = 'table' | 'chart';

interface QueryState {
  sql: string;
  /** Identifies the current run. Null when nothing is running. */
  running: string | null;
  /** How the last finished run went. It stays while the next one is running. */
  outcome: Outcome | null;
  view: ResultView;
  /** The chart, once the user has changed it. Until then, each result gets a suggested one. */
  chart: ChartDraft | null;
}

const initialState: QueryState = { sql: '', running: null, outcome: null, view: 'table', chart: null };

/** Turns a position counted in characters from 1 into a line and column. */
export function locate(sql: string, position: number) {
  if (position < 1) {
    return null;
  }
  // Postgres counts whole characters, unlike JavaScript's string length.
  const lines = Array.from(sql)
    .slice(0, position - 1)
    .join('')
    .split('\n');
  return { line: lines.length, column: Array.from(lines.at(-1)!).length + 1 };
}

const failure = (message: string): Outcome => ({
  kind: 'failure',
  failure: { message, detail: '', hint: '', at: null },
});

/** Runs SQL through the Glint server. Aborting the returned promise cancels it. */
export const runQuery = createAsyncThunk(
  'query/run',
  async ({ connectionId, sql }: { connectionId: string; sql: string }, { signal, requestId }): Promise<Outcome> => {
    try {
      const { outcome } = await queryClient.runQuery({ connectionId, sql }, { signal });
      if (outcome.case === 'result') {
        const { columns, rows, truncated, durationMs } = outcome.value;
        return {
          kind: 'result',
          id: requestId,
          result: {
            columns: columns.map(({ name, type }) => ({ name, type })),
            rows: rows.map((row) => row.values.map((value) => value.text ?? null)),
            truncated,
            durationMs: Number(durationMs),
          },
        };
      }
      if (outcome.case === 'error') {
        const { message, detail, hint, position } = outcome.value;
        return { kind: 'failure', failure: { message, detail, hint, at: locate(sql, position) } };
      }
      return failure('Glint sent an empty answer. Try again.');
    } catch (error) {
      return failure(errorMessage(error));
    }
  },
);

const querySlice = createSlice({
  name: 'query',
  initialState,
  reducers: {
    sqlChanged: (state, { payload }: PayloadAction<string>) => {
      state.sql = payload;
    },
    viewChanged: (state, { payload }: PayloadAction<ResultView>) => {
      state.view = payload;
    },
    chartEdited: (state, { payload }: PayloadAction<ChartDraft>) => {
      state.chart = payload;
    },
    /** Goes back to the suggested chart. */
    chartReset: (state) => {
      state.chart = null;
    },
    /** Forgets the current run, so that nothing arriving later is shown. */
    runDiscarded: (state) => {
      state.running = null;
      state.outcome = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(runQuery.pending, (state, { meta }) => {
        state.running = meta.requestId;
      })
      .addCase(runQuery.fulfilled, (state, { meta, payload }) => {
        if (state.running === meta.requestId) {
          state.running = null;
          state.outcome = payload;
        }
      })
      // The thunk handles its own errors, so this only happens when aborted.
      .addCase(runQuery.rejected, (state, { meta }) => {
        if (state.running === meta.requestId) {
          state.running = null;
          state.outcome = { kind: 'cancelled' };
        }
      });
  },
});

export const { sqlChanged, viewChanged, chartEdited, chartReset, runDiscarded } = querySlice.actions;
export const queryReducer = querySlice.reducer;
