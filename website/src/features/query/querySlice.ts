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

/** A chart as it was last saved, to tell what has changed and to go back to. */
export interface SavedChart {
  id: string;
  folderId: string;
  /** Goes up with each save. Saving sends it, so that nobody else's save is lost. */
  version: number;
  name: string;
  description: string;
  /** Null if its connection was deleted. */
  connectionId: string | null;
  sql: string;
  draft: ChartDraft;
}

interface QueryState {
  /** Empty until the chart has a name. */
  name: string;
  description: string;
  /** The database of a saved chart. A new chart takes it from the page's address instead. */
  connectionId: string | null;
  /** Null for a new chart. */
  saved: SavedChart | null;
  /** Whether to run the query as soon as there's a database, for a chart that has just been opened. */
  runOnOpen: boolean;
  sql: string;
  /** Identifies the current run. Null when nothing is running. */
  running: string | null;
  /** The database of the latest run, so its results never show under another one. */
  ranOn: string | null;
  /** How the last finished run went. It stays while the next one is running. */
  outcome: Outcome | null;
  view: ResultView;
  /** The chart, once the user has changed it. Until then, each result gets a suggested one. */
  chart: ChartDraft | null;
}

const initialState: QueryState = {
  name: '',
  description: '',
  connectionId: null,
  saved: null,
  runOnOpen: false,
  sql: '',
  ranOn: null,
  running: null,
  outcome: null,
  view: 'table',
  chart: null,
};

/** Puts a saved chart back as it was saved. */
function restore(state: QueryState, saved: SavedChart) {
  state.saved = saved;
  state.name = saved.name;
  state.description = saved.description;
  state.connectionId = saved.connectionId;
  state.sql = saved.sql;
  state.chart = saved.draft;
}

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
    nameChanged: (state, { payload }: PayloadAction<string>) => {
      state.name = payload;
    },
    descriptionChanged: (state, { payload }: PayloadAction<string>) => {
      state.description = payload;
    },
    /** Chooses the database of a saved chart. */
    connectionChanged: (state, { payload }: PayloadAction<string>) => {
      state.connectionId = payload;
    },
    /** Shows a saved chart, and runs its query once there's a database. */
    chartOpened: (state, { payload }: PayloadAction<SavedChart>) => {
      restore(state, payload);
      state.running = null;
      state.ranOn = null;
      state.outcome = null;
      state.view = 'chart';
      state.runOnOpen = true;
    },
    /** Runs the query again as soon as there's a database, for a chart opened while already loaded. */
    runRequested: (state) => {
      state.runOnOpen = true;
    },
    runOnOpenHandled: (state) => {
      state.runOnOpen = false;
    },
    /** After saving, what's on the page is the saved chart. The results stay. */
    chartSaved: (state, { payload }: PayloadAction<SavedChart>) => {
      restore(state, payload);
    },
    changesDiscarded: (state) => {
      if (state.saved) {
        restore(state, state.saved);
      }
    },
    /** Starts over with a new, empty chart. */
    newChartStarted: () => initialState,
    /** Forgets the current run, so that nothing arriving later is shown. */
    runDiscarded: (state) => {
      state.running = null;
      state.ranOn = null;
      state.outcome = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(runQuery.pending, (state, { meta }) => {
        state.running = meta.requestId;
        state.ranOn = meta.arg.connectionId;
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

export const {
  sqlChanged,
  viewChanged,
  chartEdited,
  runDiscarded,
  nameChanged,
  descriptionChanged,
  connectionChanged,
  chartOpened,
  runOnOpenHandled,
  runRequested,
  chartSaved,
  changesDiscarded,
  newChartStarted,
} = querySlice.actions;
export const queryReducer = querySlice.reducer;
