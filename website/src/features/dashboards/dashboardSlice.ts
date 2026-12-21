import { createAsyncThunk, createSlice, nanoid, type PayloadAction } from '@reduxjs/toolkit';
import { Code, ConnectError } from '@connectrpc/connect';

import { chartClient, dashboardClient, queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { Dashboard as DashboardMessage, RunDashboardChartResponse } from '../../gen/glint/v1/dashboard_pb';
import type { RunQueryResponse } from '../../gen/glint/v1/query_pb';
import { kindFromProto, kindToProto } from '../filters/value';
import type { ChartFilter, QueryResult } from '../query/querySlice';
import { arrange, floatUp, placeAtBottom, type Place } from './layout';

export interface DashboardChart {
  id: string;
  title: string;
  description: string;
  /** Null if its connection was deleted. */
  connectionId: string | null;
  sql: string;
  /** The chart config as JSON, as saved. */
  config: string;
  place: Place;
  /** Its own filters, as a saved chart has. */
  filters: ChartFilter[];
}

export interface Dashboard {
  id: string;
  folderId: string;
  name: string;
  description: string;
  version: number;
  /** In reading order. */
  charts: DashboardChart[];
}

/** Where one chart's query is. Results are kept only while the dashboard is open. */
export type ChartRun =
  | { kind: 'waiting' }
  | { kind: 'running' }
  | { kind: 'result'; result: QueryResult }
  | { kind: 'failure'; message: string };

export interface DashboardState {
  /** The dashboard being opened or shown. */
  id: string | null;
  /** The latest request to open it. Answers to older ones, which were cancelled or overtaken, don't count. */
  opening: string | null;
  saved: Dashboard | null;
  /** The dashboard as it's being edited, or null outside edit mode. */
  draft: Dashboard | null;
  error: string | null;
  runs: Record<string, ChartRun>;
}

const initialState: DashboardState = { id: null, opening: null, saved: null, draft: null, error: null, runs: {} };

/** Charts added while editing have ids of their own until they're saved, when the server gives them real ones. */
const localPrefix = 'new-';
/** A new or copied chart's size: half the grid's width. */
const newWidth = 16;
const newHeight = 12;

/** What saving sends: the draft, with no ids for charts the server hasn't seen. */
export function toInput({ name, description, charts }: Dashboard) {
  return {
    name,
    description,
    charts: charts.map(({ id, title, description, connectionId, sql, config, place, filters }) => ({
      id: id.startsWith(localPrefix) ? '' : id,
      title,
      description,
      connectionId: connectionId ?? '',
      sql,
      config,
      place,
      filters: filters.map((f) => ({ id: f.id, name: f.name, kind: kindToProto(f.kind), targets: f.targets })),
    })),
  };
}

/** Whether the draft differs from what's saved. */
export function hasDashboardChanges({ saved, draft }: DashboardState): boolean {
  return draft !== null && saved !== null && JSON.stringify(toInput(draft)) !== JSON.stringify(toInput(saved));
}

export type SaveFailure = { conflict: boolean; message: string };

/** Saves the draft over the dashboard, if no one else has saved it since it was opened. */
export const saveDashboard = createAsyncThunk<Dashboard, Dashboard, { rejectValue: SaveFailure }>(
  'dashboard/save',
  async (draft, { rejectWithValue }) => {
    try {
      const { dashboard } = await dashboardClient.updateDashboard({
        id: draft.id,
        version: BigInt(draft.version),
        input: toInput(draft),
      });
      return fromMessage(dashboard!);
    } catch (error) {
      return rejectWithValue({
        conflict: ConnectError.from(error).code === Code.Aborted,
        message: errorMessage(error),
      });
    }
  },
);

/** How many charts' queries run at once, so a large dashboard doesn't flood the database. */
export const runningAtOnce = 4;

export function fromMessage(d: DashboardMessage): Dashboard {
  return {
    id: d.id,
    folderId: d.folderId,
    name: d.name,
    description: d.description,
    version: Number(d.version),
    charts: d.charts.map((c) => ({
      id: c.id,
      title: c.title,
      description: c.description,
      connectionId: c.connectionId || null,
      sql: c.sql,
      config: c.config,
      place: {
        column: c.place?.column ?? 0,
        row: c.place?.row ?? 0,
        width: c.place?.width ?? 2,
        height: c.place?.height ?? 2,
      },
      filters: c.filters.map((f) => ({ id: f.id, name: f.name, kind: kindFromProto(f.kind), targets: [...f.targets] })),
    })),
  };
}

export const openDashboard = createAsyncThunk<Dashboard, string, { rejectValue: string }>(
  'dashboard/open',
  async (id, { rejectWithValue, signal }) => {
    try {
      const { dashboard } = await dashboardClient.getDashboard({ id }, { signal });
      return fromMessage(dashboard!);
    } catch (error) {
      return rejectWithValue(errorMessage(error));
    }
  },
);

type Answer = RunDashboardChartResponse['outcome'] | RunQueryResponse['outcome'];

/** What a chart shows for the server's answer to its query. */
function toRun(outcome: Answer): ChartRun {
  if (outcome.case === 'result') {
    const { columns, rows, truncated, durationMs } = outcome.value;
    return {
      kind: 'result',
      result: {
        columns: columns.map(({ name, type }) => ({ name, type })),
        rows: rows.map((row) => row.values.map((value) => value.text ?? null)),
        truncated,
        durationMs: Number(durationMs),
      },
    };
  }
  if (outcome.case === 'error') {
    return { kind: 'failure', message: outcome.value.message };
  }
  return { kind: 'failure', message: 'Glint sent an empty answer. Try again.' };
}

/** A chart's fields, as the editor or a saved chart gives them. */
export type ChartFields = Omit<DashboardChart, 'id' | 'place'>;

/**
 * Copies a saved chart into the draft, and runs it. It's the dashboard's own
 * from then on: changing either never changes the other. It keeps a copy of
 * the saved chart's filters.
 */
export const copySavedChart = createAsyncThunk<
  void,
  string,
  { state: { dashboard: DashboardState }; rejectValue: string }
>('dashboard/copySavedChart', async (chartId, { dispatch, rejectWithValue }) => {
  let fields: ChartFields;
  try {
    const { chart } = await chartClient.getChart({ id: chartId });
    fields = {
      title: chart!.name,
      description: chart!.description,
      connectionId: chart!.connectionId || null,
      sql: chart!.sql,
      config: chart!.config,
      filters: chart!.filters.map((f) => ({
        id: f.id,
        name: f.name,
        kind: kindFromProto(f.kind),
        targets: [...f.targets],
      })),
    };
  } catch (error) {
    return rejectWithValue(errorMessage(error));
  }
  const added = dispatch(chartAdded(fields));
  await dispatch(runUnsavedChart(added.payload.id));
});

/** Runs a chart in the draft as it is now, with its SQL as written. */
export const runUnsavedChart = createAsyncThunk<void, string, { state: { dashboard: DashboardState } }>(
  'dashboard/runUnsavedChart',
  async (chartId, { dispatch, getState }) => {
    const { id: dashboardId, draft } = getState().dashboard;
    const chart = draft?.charts.find((c) => c.id === chartId);
    if (!chart?.connectionId || !dashboardId) {
      return;
    }
    dispatch(chartRunStarted({ dashboardId, chartId }));
    let run: ChartRun;
    try {
      // It isn't saved yet, so its SQL goes with the request.
      const { outcome } = await queryClient.runQuery({ connectionId: chart.connectionId, sql: chart.sql });
      run = toRun(outcome);
    } catch (error) {
      run = { kind: 'failure', message: errorMessage(error) };
    }
    dispatch(chartRunFinished({ dashboardId, chartId, run }));
  },
);

/**
 * Runs the saved dashboard's charts through the server, a few at a time. The
 * server reads each chart's SQL itself. Aborting the returned promise cancels
 * the queries still going.
 */
export const runCharts = createAsyncThunk('dashboard/runCharts', async (dashboard: Dashboard, { dispatch, signal }) => {
  const queue = dashboard.charts.filter((chart) => chart.connectionId);
  const one = async (chartId: string) => {
    dispatch(chartRunStarted({ dashboardId: dashboard.id, chartId }));
    let run: ChartRun;
    try {
      const { outcome } = await dashboardClient.runDashboardChart({ dashboardId: dashboard.id, chartId }, { signal });
      run = toRun(outcome);
    } catch (error) {
      run = { kind: 'failure', message: errorMessage(error) };
    }
    // A cancelled run's answer is for a page that's gone, or run again.
    if (!signal.aborted) {
      dispatch(chartRunFinished({ dashboardId: dashboard.id, chartId, run }));
    }
  };
  const worker = async () => {
    for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
      await one(next.id);
    }
  };
  await Promise.all(Array.from({ length: runningAtOnce }, worker));
});

const dashboardSlice = createSlice({
  name: 'dashboard',
  initialState,
  reducers: {
    editStarted(state) {
      state.draft = state.saved;
    },
    /** Drops every change since Edit. */
    editCancelled(state) {
      state.draft = null;
    },
    dashboardNamed(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        state.draft.name = payload;
      }
    },
    dashboardDescribed(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        state.draft.description = payload;
      }
    },
    /** Moves or resizes a chart. Others it would cover move down. */
    chartPlaced(state, { payload }: PayloadAction<{ id: string; place: Place }>) {
      if (state.draft) {
        state.draft.charts = arrange(state.draft.charts, payload.id, payload.place);
      }
    },
    /** Adds a chart at the bottom, at the left. */
    chartAdded: {
      reducer(state, { payload }: PayloadAction<ChartFields & { id: string }>) {
        const draft = state.draft;
        if (draft) {
          draft.charts.push({ ...payload, place: placeAtBottom(draft.charts, newWidth, newHeight) });
        }
      },
      prepare: (fields: ChartFields) => ({ payload: { ...fields, id: localPrefix + nanoid() } }),
    },
    /** Takes a chart back from the editor, new or changed, with the results it ran with there. */
    chartChangedInEditor: {
      reducer(
        state,
        { payload }: PayloadAction<{ id: string; isNew: boolean; fields: ChartFields; result: QueryResult | null }>,
      ) {
        const draft = state.draft;
        if (!draft) {
          return;
        }
        const existing = draft.charts.find((chart) => chart.id === payload.id);
        if (existing) {
          Object.assign(existing, payload.fields);
        } else if (payload.isNew) {
          draft.charts.push({
            ...payload.fields,
            id: payload.id,
            place: placeAtBottom(draft.charts, newWidth, newHeight),
          });
        } else {
          return;
        }
        if (payload.result) {
          state.runs[payload.id] = { kind: 'result', result: payload.result };
        } else {
          delete state.runs[payload.id];
        }
      },
      prepare: (chartId: string | null, fields: ChartFields, result: QueryResult | null) => ({
        payload: { id: chartId ?? localPrefix + nanoid(), isNew: chartId === null, fields, result },
      }),
    },
    chartRemoved(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        // What was below it floats up into the room.
        state.draft.charts = floatUp(state.draft.charts.filter((chart) => chart.id !== payload));
      }
    },
    /** Adds a copy of a chart at the bottom, with the original's results until it runs itself. */
    chartDuplicated: {
      reducer(state, { payload }: PayloadAction<{ id: string; copyId: string }>) {
        const draft = state.draft;
        const original = draft?.charts.find((chart) => chart.id === payload.id);
        if (!draft || !original) {
          return;
        }
        const place = placeAtBottom(draft.charts, original.place.width, original.place.height);
        draft.charts.push({ ...original, id: payload.copyId, title: `${original.title} (copy)`.slice(0, 100), place });
        const run = state.runs[payload.id];
        if (run) {
          state.runs[payload.copyId] = run;
        }
      },
      prepare: (id: string) => ({ payload: { id, copyId: localPrefix + nanoid() } }),
    },
    chartRunStarted(state, { payload }: PayloadAction<{ dashboardId: string; chartId: string }>) {
      if (state.id === payload.dashboardId) {
        state.runs[payload.chartId] = { kind: 'running' };
      }
    },
    chartRunFinished(state, { payload }: PayloadAction<{ dashboardId: string; chartId: string; run: ChartRun }>) {
      if (state.id === payload.dashboardId) {
        state.runs[payload.chartId] = payload.run;
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(openDashboard.pending, (state, { meta }) => {
        // Another dashboard's charts don't show while this one loads.
        if (state.id !== meta.arg) {
          state.saved = null;
          state.runs = {};
        }
        state.draft = null;
        state.id = meta.arg;
        state.opening = meta.requestId;
        state.error = null;
      })
      .addCase(openDashboard.fulfilled, (state, { payload, meta }) => {
        if (state.opening === meta.requestId) {
          state.saved = payload;
          state.opening = null;
        }
      })
      .addCase(openDashboard.rejected, (state, { meta, payload }) => {
        if (state.opening === meta.requestId && !meta.aborted) {
          state.error = payload ?? 'This dashboard couldn’t be opened.';
          state.opening = null;
        }
      })
      .addCase(saveDashboard.fulfilled, (state, { payload, meta }) => {
        if (state.id !== payload.id) {
          return;
        }
        // Charts keep their order, so new ones' results move to the ids the server gave them.
        meta.arg.charts.forEach((chart, i) => {
          const saved = payload.charts[i];
          const run = state.runs[chart.id];
          if (saved && run && saved.id !== chart.id) {
            state.runs[saved.id] = run;
            delete state.runs[chart.id];
          }
        });
        state.saved = payload;
        state.draft = null;
      })
      .addCase(runCharts.pending, (state, { meta }) => {
        if (state.id !== meta.arg.id) {
          return;
        }
        // A chart with no database isn't run. Its box says why.
        for (const chart of meta.arg.charts.filter((c) => c.connectionId)) {
          state.runs[chart.id] = { kind: 'waiting' };
        }
      });
  },
});

export const {
  chartRunStarted,
  chartRunFinished,
  editStarted,
  editCancelled,
  dashboardNamed,
  dashboardDescribed,
  chartPlaced,
  chartRemoved,
  chartDuplicated,
  chartAdded,
  chartChangedInEditor,
} = dashboardSlice.actions;
export const dashboardReducer = dashboardSlice.reducer;
