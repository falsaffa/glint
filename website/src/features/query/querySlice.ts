import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { chartClient, dashboardClient, documentClient, filterClient, queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { AnalyzeSettings } from '../../charts/analyze/analysis';
import type { DistributionChartConfig } from '../../charts/config';
import { draftFromConfig, type ChartDraft } from '../../charts/draft';
import type { ChartFilterValue } from '../../gen/glint/v1/chart_pb';
import type { DashboardFilterValue } from '../../gen/glint/v1/dashboard_content_pb';
import type { FilterTarget, FilterValue } from '../../gen/glint/v1/filter_pb';
import { grainFromProto, utf16Positions, type Grain } from '../filters/time';
import { fits, kindFromProto, writtenChoice, type FilterChoice, type Kind } from '../filters/value';
import type { Access } from '../folders/foldersSlice';
import { targetInside, targetOutside } from './countInSql';
import { readResult } from './result';

export interface QueryResult {
  columns: { name: string; type: string }[];
  /** Values as Postgres prints them. Null means NULL. */
  rows: (string | null)[][];
  /** The row that ClickHouse's WITH TOTALS adds, which isn't among the rows. */
  totals?: (string | null)[];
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

/** Something the organization, or the user, has defined about a table that the SQL reads. */
export interface TableContext {
  id: string;
  name: string;
  meaning: string;
  /** Whether it's a condition that Glint looked for in the SQL and didn't find. */
  notFound: boolean;
}

type Outcome =
  | {
      kind: 'result';
      /** Identifies the run that produced it. */
      id: string;
      /** The SQL that produced it, which may have changed since. */
      sql: string;
      result: QueryResult;
      /** Only for SQL from the editor, not for a saved chart run as it is. */
      context: TableContext[];
    }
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
  /** Empty for a Viewer, who never gets a chart's SQL. */
  sql: string;
  draft: ChartDraft;
  filters: ChartFilter[];
  /** The user's access to the chart, through its folder or its own grants. Below Editor, it opens read-only. */
  access: Access;
  /** The user's access to its folder. None means it was shared with them on its own, and folderId is empty. */
  folderAccess: Access;
  /** Whether the user can query its database, and so change its SQL. */
  canQuery: boolean;
}

/** A chart that an AI app showed the user, and that isn't saved. */
export interface ShownChart {
  id: string;
  name: string;
  connectionId: string;
  sql: string;
  draft: ChartDraft;
}

/** A Chart Filter: a name for some conditions in the SQL, whose value can be changed. */
export interface ChartFilter {
  id: string;
  name: string;
  /** What its conditions hold. They're all of one kind. */
  kind: Kind;
  /** The conditions it changes, as FindFilters identifies them. */
  targets: string[];
}

/** Conditions on one column in the SQL that a filter can change. */
export interface FoundTarget {
  target: string;
  /** Where they are: "main query" or "CTE recent_orders". */
  place: string;
  /** The column side, as written. */
  column: string;
  columnName: string;
  kind: Kind;
  /** The value the SQL has now. Null if Glint can't put it into words. */
  written: FilterChoice | null;
  writtenSql: string;
  /** The units a time grain can be given. Empty for a condition. */
  grains: Grain[];
  /** Where the conditions are in the SQL, in JavaScript string positions. */
  ranges: { from: number; to: number }[];
}

/** A condition that can't be a filter, and why, as the server reads it. */
export interface SkippedCondition {
  column: string;
  place: string;
  reason: string;
  range: { from: number; to: number } | null;
}

interface FiltersState {
  /** The chart's filters. */
  list: ChartFilter[];
  /** Values chosen for this viewing, by filter. They aren't changes to the chart. */
  values: Record<string, FilterChoice>;
  /** What the server found in the SQL most recently looked at. */
  found: {
    sql: string;
    connectionId: string | null;
    targets: FoundTarget[];
    unreadable: string;
    skipped?: SkippedCondition[];
  } | null;
  /** Identifies the current search. Null when not looking. */
  finding: string | null;
  /** Filters switched off since the chart was opened. They aren't part of the chart. */
  off: ChartFilter[];
  /** The ids of all of them, on or off, in the order they have above the chart. */
  order: string[];
}

const noFilters: FiltersState = { list: [], values: {}, found: null, finding: null, off: [], order: [] };

/** What a chart in the editor belongs to, when it isn't a saved chart of its own. */
export interface ChartOwner {
  kind: 'dashboard' | 'document';
  id: string;
}

/**
 * A chart that belongs to a dashboard or a document, being changed in the
 * editor. It's saved with what it belongs to, not on its own.
 */
export interface OwnedChartEditing {
  owner: ChartOwner;
  /** Null for a chart being added. */
  chartId: string | null;
  /** A chart being made, with an id already, as a document's new chart has: it opens as a new one does. */
  fresh?: boolean;
  /** What it was when the editor opened, to tell whether it has changed. */
  original: string;
  /**
   * Opened from its dashboard or document as it's read, apart from any draft, to
   * save as a new chart or straight to its owner. Otherwise it's from edit mode,
   * and Done puts it in the draft.
   */
  opened: boolean;
}

interface QueryState {
  /** Set while the editor is changing a dashboard's or a document's chart. */
  editing: OwnedChartEditing | null;
  /** Whether the editor has a context entry's chart, such as a metric's, which is saved with the entry. */
  forMetric: boolean;
  /** Empty until the chart has a name. */
  name: string;
  description: string;
  /** The database of a saved chart. A new chart takes it from the page's address instead. */
  connectionId: string | null;
  /** Null for a new chart. */
  saved: SavedChart | null;
  /** Set for a new chart that was opened from an AI app's link, as it was then. */
  shown: ShownChart | null;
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
  /** What's chosen under Analyze for this viewing, once it is. It isn't a change to the chart. */
  analyze: AnalyzeSettings | null;
  /**
   * What the SQL was before and after counting its values, and the column that
   * has the counts. `inside` is whether the filters' conditions are inside it.
   */
  counting: { before: string; after: string; column: string; inside: boolean } | null;
  filters: FiltersState;
}

const initialState: QueryState = {
  editing: null,
  forMetric: false,
  name: '',
  description: '',
  connectionId: null,
  saved: null,
  shown: null,
  runOnOpen: false,
  sql: '',
  ranOn: null,
  running: null,
  outcome: null,
  view: 'table',
  chart: null,
  analyze: null,
  counting: null,
  filters: noFilters,
};

/** Puts a saved chart back as it was saved. */
function restore(state: QueryState, saved: SavedChart) {
  state.saved = saved;
  state.shown = null;
  state.name = saved.name;
  state.description = saved.description;
  state.connectionId = saved.connectionId;
  state.sql = saved.sql;
  state.chart = saved.draft;
  setFilters(state.filters, saved.filters);
  // Values stay only for filters that are still there, with the same kind.
  state.filters.values = keepFitting(state.filters.values, saved.filters);
}

/** Makes these the chart's filters. Any others switched off stay as they are. */
function setFilters(filters: FiltersState, list: ChartFilter[]) {
  const ids = list.map((f) => f.id);
  const taken = new Set(list.flatMap((f) => f.targets));
  filters.list = list.map((f) => ({ ...f, targets: [...f.targets] }));
  filters.order = [...ids, ...filters.order.filter((id) => !ids.includes(id))];
  filters.off = filters.off.filter((f) => !ids.includes(f.id) && !f.targets.some((t) => taken.has(t)));
}

/** The values that are for one of the filters, and fit its kind. */
function keepFitting(values: Record<string, FilterChoice>, list: ChartFilter[]): Record<string, FilterChoice> {
  return Object.fromEntries(
    Object.entries(values).filter(([id, value]) => {
      const filter = list.find((f) => f.id === id);
      return filter && fits(value, filter.kind);
    }),
  );
}

/** What the editor's chart is now, to compare with what it was. */
export function editorSnapshot({ name, description, connectionId, sql, chart, filters }: QueryState): string {
  return JSON.stringify([name, description, connectionId, sql, chart?.json ?? null, filters.list]);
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

interface RunArgs {
  connectionId: string;
  sql: string;
  filters?: FilterValue[];
  /** Runs a saved chart with no changes as saved, with periods for its filters by id. */
  chart?: { id: string; filters: ChartFilterValue[] };
  /** Runs a saved dashboard chart with no changes through the dashboard, with values for its filters by id. */
  dashboardChart?: { dashboardId: string; chartId: string; filters: DashboardFilterValue[] };
  /** Runs a saved document chart with no changes through the document, with values for its filters by id, or none. */
  documentChart?: { documentId: string; chartId: string; filters: DashboardFilterValue[] };
  /** Why the query can't run, such as a filter that's no longer in the SQL. */
  refuse?: string;
  /** Runs a MongoDB pipeline only up to this step, counted from 1, to check it while building. */
  stopAfterStep?: number;
}

/** Runs SQL through the Glint server. Aborting the returned promise cancels it. */
export const runQuery = createAsyncThunk(
  'query/run',
  async (
    { connectionId, sql, filters, chart, dashboardChart, documentChart, refuse, stopAfterStep }: RunArgs,
    { signal, requestId },
  ): Promise<Outcome> => {
    if (refuse) {
      return failure(refuse);
    }
    try {
      const request = {
        connectionId,
        query: sql,
        ...(filters?.length ? { filters } : {}),
        ...(stopAfterStep ? { stopAfterStep } : {}),
      };
      let context: TableContext[] = [];
      const runFromEditor = async () => {
        const answer = await queryClient.runQuery(request, { signal });
        context = (answer.context ?? []).map(({ id, name, meaning, conditionNotFound }) => ({
          id,
          name,
          meaning,
          notFound: conditionNotFound,
        }));
        return answer;
      };
      const { outcome } = chart
        ? await chartClient.runChart({ chartId: chart.id, filters: chart.filters }, { signal })
        : dashboardChart
          ? await dashboardClient.runDashboardChart(
              {
                dashboardId: dashboardChart.dashboardId,
                chartId: dashboardChart.chartId,
                chartFilters: dashboardChart.filters,
                // Run always asks the database, whatever the dashboard's kept results are.
                refresh: true,
              },
              { signal },
            )
          : documentChart
            ? await documentClient.runDocumentChart(
                {
                  documentId: documentChart.documentId,
                  chartId: documentChart.chartId,
                  chartFilters: documentChart.filters,
                  // The values in the editor are all there are: one cleared isn't the document's again.
                  noFixedValues: true,
                },
                { signal },
              )
            : await runFromEditor();
      if (outcome.case === 'result') {
        return { kind: 'result', id: requestId, sql, result: readResult(outcome.value), context };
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

/** Reads the conditions that the server found in some SQL. */
export function foundTargets(sql: string, targets: FilterTarget[]): FoundTarget[] {
  const position = utf16Positions(sql);
  return targets.map((t) => ({
    target: t.target,
    place: t.place,
    column: t.column,
    columnName: t.columnName,
    kind: kindFromProto(t.kind),
    written: writtenChoice(t),
    writtenSql: t.writtenQuery,
    grains: (t.grainUnits ?? []).map(grainFromProto).filter((grain) => grain !== null),
    ranges: t.ranges.map((r) => ({ from: position(r.start), to: position(r.end) })),
  }));
}

/** Asks the server which conditions in the SQL a filter can change. */
export const findFilters = createAsyncThunk(
  'query/findFilters',
  async ({ connectionId, sql }: { connectionId: string | null; sql: string }, { signal }) => {
    try {
      const found = await filterClient.findFilters({ connectionId: connectionId ?? '', query: sql }, { signal });
      const position = utf16Positions(sql);
      // Tests' stand-ins for the server leave skipped out.
      const skipped = (found.skipped ?? []).map((s) => ({
        column: s.column,
        place: s.place,
        reason: s.reason,
        range: s.range ? { from: position(s.range.start), to: position(s.range.end) } : null,
      }));
      return { unreadable: found.unreadable, targets: foundTargets(sql, found.targets), skipped };
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return { unreadable: `Glint couldn’t look for filters: ${errorMessage(error)}`, targets: [], skipped: [] };
    }
  },
);

/** Takes a target out of whichever filter has it, on or off, and drops filters left with none. */
function release(filters: FiltersState, target: string) {
  for (const filter of [...filters.list, ...filters.off]) {
    filter.targets = filter.targets.filter((t) => t !== target);
  }
  for (const filter of filters.list.filter((f) => f.targets.length === 0)) {
    delete filters.values[filter.id];
  }
  filters.list = filters.list.filter((f) => f.targets.length > 0);
  filters.off = filters.off.filter((f) => f.targets.length > 0);
}

/**
 * Keeps a distribution on its counts when the SQL that counts is undone, or done
 * again. Only for exactly the SQL from before and after: with any other, a count
 * column that's missing is a mistake to point out, since counting each row
 * instead could draw the wrong shape.
 */
function followCounts(state: QueryState, ranSql: string) {
  const { chart, counting } = state;
  if (!counting || !chart?.configIsCurrent || chart.config.type !== 'distribution') {
    return;
  }
  const { counts, ...config } = chart.config;
  if (ranSql === counting.before && counts?.column === counting.column) {
    state.chart = draftFromConfig(config);
  } else if (ranSql === counting.after && !counts) {
    state.chart = draftFromConfig({ ...config, counts: { column: counting.column } });
  }
}

/**
 * Moves filters with their conditions when SQL that counts is undone, or done
 * again: the conditions are the same, in a query that's inside another or not.
 */
function followConditions({ counting, filters }: QueryState, sql: string) {
  if (!counting || sql !== (counting.inside ? counting.before : counting.after)) {
    return;
  }
  counting.inside = !counting.inside;
  for (const filter of [...filters.list, ...filters.off]) {
    filter.targets = filter.targets.map(counting.inside ? targetInside : targetOutside);
  }
}

const querySlice = createSlice({
  name: 'query',
  initialState,
  reducers: {
    sqlChanged: (state, { payload }: PayloadAction<string>) => {
      state.sql = payload;
      // Right away, since the SQL can run before the server has read its conditions.
      followConditions(state, payload);
    },
    /** Puts SQL that counts the values in the editor, with the chart that reads it. */
    sqlCounted: (
      state,
      { payload }: PayloadAction<{ sql: string; config: DistributionChartConfig; counts: string }>,
    ) => {
      state.counting = { before: state.sql, after: payload.sql, column: payload.counts, inside: false };
      state.sql = payload.sql;
      followConditions(state, payload.sql);
      state.chart = draftFromConfig({ ...payload.config, counts: { column: payload.counts } });
    },
    viewChanged: (state, { payload }: PayloadAction<ResultView>) => {
      state.view = payload;
    },
    chartEdited: (state, { payload }: PayloadAction<ChartDraft>) => {
      state.chart = payload;
    },
    analyzeChanged: (state, { payload }: PayloadAction<AnalyzeSettings>) => {
      state.analyze = payload;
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
      state.filters = noFilters;
      state.counting = null;
      restore(state, payload);
      state.analyze = null;
      state.running = null;
      state.ranOn = null;
      state.outcome = null;
      state.view = 'chart';
      state.runOnOpen = true;
    },
    /** Shows a new chart that an AI app made. It runs at once, and can be changed and saved. */
    shownChartOpened: (_state, { payload }: PayloadAction<ShownChart>) => ({
      ...initialState,
      shown: payload,
      name: payload.name,
      connectionId: payload.connectionId,
      sql: payload.sql,
      chart: payload.draft,
      view: 'chart' as const,
      runOnOpen: true,
    }),
    /**
     * Shows a context entry's chart in the editor, or a new one for it, which is
     * saved with the entry. Only one on an attached dashboard has a name of its own.
     */
    metricChartOpened: (
      _state,
      {
        payload,
      }: PayloadAction<{
        connectionId: string;
        sql: string;
        draft: ChartDraft | null;
        filters: ChartFilter[];
        name?: string;
        description?: string;
        /** Values for its filters to start with, such as those that a document shows it with. */
        values?: Record<string, FilterChoice>;
      }>,
    ) => ({
      ...initialState,
      forMetric: true,
      name: payload.name ?? '',
      description: payload.description ?? '',
      connectionId: payload.connectionId,
      sql: payload.sql,
      chart: payload.draft,
      view: payload.draft ? ('chart' as const) : ('table' as const),
      runOnOpen: payload.sql !== '',
      filters: {
        ...noFilters,
        list: payload.filters.map((f) => ({ ...f, targets: [...f.targets] })),
        order: payload.filters.map((f) => f.id),
        values: { ...payload.values },
      },
    }),
    /**
     * Shows one of a dashboard's or a document's charts in the editor. Its
     * results from there come too, so it needn't run again.
     */
    ownedChartOpened: (
      _state,
      {
        payload,
      }: PayloadAction<{
        owner: ChartOwner;
        chartId: string | null;
        name: string;
        description: string;
        connectionId: string | null;
        sql: string;
        draft: ChartDraft | null;
        result: QueryResult | null;
        filters: ChartFilter[];
        /** Values for its filters to start with, such as the dashboard's own, or a document chart's fixed values. */
        values?: Record<string, FilterChoice>;
        opened?: boolean;
        fresh?: boolean;
      }>,
    ) => {
      const { owner, chartId, name, description, connectionId, sql, draft, result, filters } = payload;
      const state: QueryState = {
        ...initialState,
        name,
        description,
        connectionId,
        sql,
        chart: draft,
        view: draft ? 'chart' : 'table',
        editing: null,
        filters: {
          ...noFilters,
          list: filters.map((f) => ({ ...f, targets: [...f.targets] })),
          order: filters.map((f) => f.id),
          values: { ...payload.values },
        },
      };
      if (result && connectionId) {
        state.outcome = { kind: 'result', id: owner.kind, sql, result, context: [] };
        state.ranOn = connectionId;
      }
      state.editing = {
        owner,
        chartId,
        original: editorSnapshot(state),
        opened: payload.opened ?? false,
        ...(payload.fresh ? { fresh: true } : {}),
      };
      return state;
    },
    /** Runs the query again as soon as there's a database, for a chart opened while already loaded. */
    runRequested: (state) => {
      state.runOnOpen = true;
    },
    /** After saving, what's on the page is the saved chart. The results stay. */
    chartSaved: (state, { payload }: PayloadAction<SavedChart>) => {
      restore(state, payload);
      // A dashboard's chart saved as a new chart is that chart from now on.
      state.editing = null;
    },
    changesDiscarded: (state) => {
      if (state.saved) {
        state.counting = null;
        restore(state, state.saved);
      }
    },
    /** Starts over with a new, empty chart. */
    newChartStarted: () => initialState,
    /** Moves a target into an existing filter, or with null, out of any. */
    filterTargetAssigned: {
      reducer: (state, { payload }: PayloadAction<{ target: string; filterId: string | null }>) => {
        const { filters } = state;
        const into = filters.list.find((f) => f.id === payload.filterId);
        const kind = filters.found?.targets.find((t) => t.target === payload.target)?.kind;
        // A filter's conditions are all of one kind.
        if (into && kind !== into.kind) {
          return;
        }
        release(filters, payload.target);
        into?.targets.push(payload.target);
      },
      prepare: (target: string, filterId: string | null) => ({ payload: { target, filterId } }),
    },
    /** Makes a target a filter, or puts back the filter it was, as it was. */
    filterSwitchedOn: {
      reducer: (state, { payload }: PayloadAction<{ target: string; id: string; name: string; kind: Kind }>) => {
        const { filters } = state;
        const before = filters.off.find((f) => f.targets.includes(payload.target));
        if (!before) {
          const { target, ...filter } = payload;
          filters.list.push({ ...filter, targets: [target] });
          filters.order.push(filter.id);
          return;
        }
        // Any of its conditions that left the SQL in the meantime stay out.
        const inSql = (target: string) => filters.found?.targets.some((t) => t.target === target);
        filters.off = filters.off.filter((f) => f.id !== before.id);
        filters.list.push({ ...before, targets: before.targets.filter(inSql) });
        filters.list.sort((a, b) => filters.order.indexOf(a.id) - filters.order.indexOf(b.id));
      },
      prepare: (target: string, name: string, kind: Kind) => ({
        payload: { target, name, kind, id: crypto.randomUUID() },
      }),
    },
    /** Takes a filter off the chart. It's kept until the page is left, so that it can come back as it was. */
    filterSwitchedOff: (state, { payload }: PayloadAction<string>) => {
      const { filters } = state;
      const filter = filters.list.find((f) => f.id === payload);
      if (filter) {
        filters.list = filters.list.filter((f) => f.id !== payload);
        filters.off.push(filter);
        delete filters.values[payload];
      }
    },
    filterRenamed: (state, { payload }: PayloadAction<{ id: string; name: string }>) => {
      const filter = state.filters.list.find((f) => f.id === payload.id);
      if (filter) {
        filter.name = payload.name;
      }
    },
    /** Chooses a period for this viewing, or with null, goes back to what the SQL says. */
    filterValueChanged: (state, { payload }: PayloadAction<{ id: string; value: FilterChoice | null }>) => {
      if (payload.value) {
        state.filters.values[payload.id] = payload.value;
      } else {
        delete state.filters.values[payload.id];
      }
    },
    /** Takes values from the page's address, for the filters the chart has. */
    filterValuesLoaded: (state, { payload }: PayloadAction<Record<string, FilterChoice>>) => {
      state.filters.values = keepFitting(payload, state.filters.list);
    },
    /** Forgets the current run, so that nothing arriving later is shown. */
    runDiscarded: (state) => {
      state.running = null;
      state.ranOn = null;
      state.outcome = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(findFilters.pending, (state, { meta }) => {
        state.filters.finding = meta.requestId;
      })
      .addCase(findFilters.rejected, (state, { meta }) => {
        if (state.filters.finding === meta.requestId) {
          state.filters.finding = null;
        }
      })
      .addCase(findFilters.fulfilled, (state, { meta, payload }) => {
        const { filters } = state;
        if (filters.finding !== meta.requestId) {
          return;
        }
        filters.finding = null;
        filters.found = { ...meta.arg, ...payload };
      })
      .addCase(runQuery.pending, (state, { meta }) => {
        state.running = meta.requestId;
        state.ranOn = meta.arg.connectionId;
      })
      .addCase(runQuery.fulfilled, (state, { meta, payload }) => {
        if (state.running === meta.requestId) {
          state.running = null;
          state.outcome = payload;
          if (payload.kind === 'result') {
            followCounts(state, payload.sql);
          }
          // A run that was cancelled starts again; one that finished doesn't.
          state.runOnOpen = false;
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
  sqlCounted,
  viewChanged,
  chartEdited,
  analyzeChanged,
  runDiscarded,
  nameChanged,
  descriptionChanged,
  connectionChanged,
  chartOpened,
  shownChartOpened,
  ownedChartOpened,
  metricChartOpened,
  runRequested,
  chartSaved,
  changesDiscarded,
  newChartStarted,
  filterTargetAssigned,
  filterSwitchedOn,
  filterSwitchedOff,
  filterRenamed,
  filterValueChanged,
  filterValuesLoaded,
} = querySlice.actions;
export const queryReducer = querySlice.reducer;
