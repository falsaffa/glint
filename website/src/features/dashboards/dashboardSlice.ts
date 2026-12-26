import { create } from '@bufbuild/protobuf';
import { timestampMs, type Timestamp } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { Code, ConnectError } from '@connectrpc/connect';

import { chartClient, dashboardClient, queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { Chart as SavedChart } from '../../gen/glint/v1/chart_pb';
import { TextPadding } from '../../gen/glint/v1/dashboard_content_pb';
import { type Dashboard as DashboardMessage, type RunDashboardChartResponse } from '../../gen/glint/v1/dashboard_pb';
import { DashboardFilterValueSchema, type DashboardFilterValue } from '../../gen/glint/v1/dashboard_content_pb';
import { FilterValueSchema } from '../../gen/glint/v1/filter_pb';
import type { RunDocumentChartResponse } from '../../gen/glint/v1/document_pb';
import type { RunQueryResponse } from '../../gen/glint/v1/query_pb';
import {
  choiceFromProto,
  choiceToProto,
  fits,
  kindFromProto,
  kindNames,
  kindToProto,
  type FilterChoice,
  type Kind,
} from '../filters/value';
import type { ChartFilter, QueryResult } from '../query/querySlice';
import { accessFromProto, type Access } from '../folders/foldersSlice';
import { arrange, floatUp, placeAt, placeAtBottom, type GridBox, type Place, type Placed } from './layout';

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
  /**
   * False when the user can't query its database, so its SQL can't change.
   * Unset for a chart made or changed here, which they could query.
   */
  canQuery?: boolean;
}

/** Text on a dashboard, straight on the page. */
export interface DashboardText {
  id: string;
  /** Markdown, as written. */
  markdown: string;
  place: Place;
  /** The room around it, inside its place. */
  padding: TextPadding;
}

/** One of a dashboard chart's filters. */
export interface FilterLink {
  chartId: string;
  filterId: string;
}

/** A dashboard filter: one value for some of its charts' filters, all of its kind. */
export interface DashboardFilter {
  id: string;
  name: string;
  kind: Kind;
  /** Each chart filter is linked to at most one dashboard filter. */
  links: FilterLink[];
  /** The value the dashboard opens with. Null means each chart's own. */
  startsAs: FilterChoice | null;
}

export interface Dashboard {
  id: string;
  folderId: string;
  name: string;
  description: string;
  version: number;
  /** In reading order. */
  charts: DashboardChart[];
  texts: DashboardText[];
  /** In the order the filter bar shows them. */
  filters: DashboardFilter[];
  /** The user's access to the dashboard, through its folder or its own grants. Below Editor, it can't be edited. */
  access: Access;
  /** The user's access to its folder. None means it was shared with them on its own, and folderId is empty. */
  folderAccess: Access;
  /** For how many minutes its results are kept, or null for the default. Zero is not at all. */
  cacheMinutes: number | null;
  defaultCacheMinutes: number;
}

/** Where one chart's query is. This page has results only while the dashboard is open. */
export type ChartRun =
  | { kind: 'waiting' }
  | { kind: 'running' }
  /** ranAt is when the database was asked, which can be a while ago. Results from the chart editor have none. */
  | { kind: 'result'; result: QueryResult; ranAt?: number }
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
  /** Values chosen for the dashboard's filters, for this viewing. They aren't changes to the dashboard. */
  values: Record<string, FilterChoice>;
}

const initialState: DashboardState = {
  id: null,
  opening: null,
  saved: null,
  draft: null,
  error: null,
  runs: {},
  values: {},
};

/**
 * Charts and text added while editing have ids of their own until they're saved, when
 * the server gives them real ones. The server sees they aren't the
 * dashboard's, and moves their links to the ids it gives.
 */
const newId = () => crypto.randomUUID();
/** A new or copied chart's size: half the grid's width. */
const newWidth = 16;
const newHeight = 12;
/** New text's: the grid's full width. */
const newTextWidth = 32;
const newTextHeight = 4;
/** Text can be shorter than a chart, so that a heading doesn't leave a gap under it. */
export const minTextHeight = 2;
/** The most a dashboard can hold, which the server checks too. */
export const maxCharts = 50;
export const maxTexts = 50;
/** The most characters one text can have. */
export const maxTextLength = 10_000;

/** Everything on the dashboard's grid, charts and text alike, for the layout rules. */
const placedOn = ({ charts, texts }: Dashboard): Placed[] => [
  ...charts.map(({ id, place }) => ({ id, place })),
  ...texts.map(({ id, place }) => ({ id, place, minHeight: minTextHeight })),
];

/** Lays the draft out again by one of the layout rules. */
function layOut(draft: Dashboard, rule: (items: Placed[]) => Placed[]) {
  const places = new Map(rule(placedOn(draft)).map(({ id, place }) => [id, place]));
  for (const item of [...draft.charts, ...draft.texts]) {
    item.place = places.get(item.id) ?? item.place;
  }
}

/**
 * Lays the draft out with something new in it, which was added from an empty
 * box of the grid, or else goes at the bottom.
 */
function settleNew(draft: Dashboard, id: string, box: GridBox | null) {
  layOut(draft, (items) => {
    const added = items.find((item) => item.id === id)!;
    // The grid shows the others floated up, so the box is counted among them so.
    const others = floatUp(items.filter((item) => item !== added));
    const { width, height } = added.place;
    const place = box && placeAt(others, box, added.place);
    return place
      ? arrange([...others, added], id, place)
      : [...others, { ...added, place: placeAtBottom(others, width, height, added.minHeight) }];
  });
}
/** Until it's settled. */
const unplaced = (width: number, height: number): Place => ({ column: 0, row: 0, width, height });

/** What saving sends. */
export const toInput = ({ name, description, ...content }: Dashboard) => ({ name, description, ...contentToInput(content) });

/** What's on a dashboard, as saving sends it. */
export function contentToInput({ charts, texts, filters }: Pick<Dashboard, 'charts' | 'texts' | 'filters'>) {
  return {
    filters: filters.map((f) => ({
      id: f.id,
      name: f.name.trim(),
      kind: kindToProto(f.kind),
      links: f.links.map((l) => ({ ...l })),
      startsAs: f.startsAs ? create(FilterValueSchema, { value: choiceToProto(f.startsAs) }) : undefined,
    })),
    charts: charts.map(({ id, title, description, connectionId, sql, config, place, filters }) => ({
      id,
      title,
      description,
      connectionId: connectionId ?? '',
      sql,
      config,
      place,
      filters: filters.map((f) => ({ id: f.id, name: f.name, kind: kindToProto(f.kind), targets: f.targets })),
    })),
    // Text with nothing in it isn't kept.
    texts: texts.filter((t) => t.markdown.trim()).map(({ id, markdown, place, padding }) => ({ id, markdown, place, padding })),
  };
}

/** What saving would send, as text to compare. Each change makes a new dashboard, so it's worked out once for each. */
const written = new WeakMap<Dashboard, string>();
function asWritten(dashboard: Dashboard): string {
  let text = written.get(dashboard);
  if (text === undefined) {
    text = JSON.stringify(toInput(dashboard));
    written.set(dashboard, text);
  }
  return text;
}

/** Whether the draft differs from what's saved. */
export function hasDashboardChanges({ saved, draft }: DashboardState): boolean {
  return draft !== null && saved !== null && draft !== saved && asWritten(draft) !== asWritten(saved);
}

export type SaveFailure = { conflict: boolean; message: string };

/**
 * Saves the draft over the dashboard, if no one else has saved it since it was
 * opened, or with overwrite, whatever they saved.
 */
export const saveDashboard = createAsyncThunk<
  Dashboard,
  { draft: Dashboard; overwrite?: boolean },
  { rejectValue: SaveFailure }
>(
  'dashboard/save',
  async ({ draft, overwrite = false }, { rejectWithValue }) => {
    try {
      const { dashboard } = await dashboardClient.updateDashboard({
        id: draft.id,
        version: BigInt(draft.version),
        input: toInput(draft),
        overwrite,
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
    ...contentFromMessage(d),
    access: accessFromProto(d.access),
    folderAccess: accessFromProto(d.folderAccess),
    cacheMinutes: d.settings?.cacheMinutes ?? null,
    defaultCacheMinutes: d.defaultCacheMinutes,
  };
}

/** What's on a dashboard, or on a copy of one. */
export function contentFromMessage(
  d: Pick<DashboardMessage, 'charts' | 'texts' | 'filters'>,
): Pick<Dashboard, 'charts' | 'texts' | 'filters'> {
  return {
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
      canQuery: c.canQuery,
    })),
    texts: d.texts.map((t) => ({
      id: t.id,
      markdown: t.markdown,
      place: {
        column: t.place?.column ?? 0,
        row: t.place?.row ?? 0,
        width: t.place?.width ?? newTextWidth,
        height: t.place?.height ?? newTextHeight,
      },
      padding: t.padding,
    })),
    filters: d.filters.map((f) => ({
      id: f.id,
      name: f.name,
      kind: kindFromProto(f.kind),
      links: f.links.map((l) => ({ chartId: l.chartId, filterId: l.filterId })),
      startsAs: f.startsAs ? choiceFromProto(f.startsAs.value) : null,
    })),
  };
}

/** The value a dashboard filter has now: one chosen for this viewing, or the one it starts as. */
export function currentValue(filter: DashboardFilter, values: Record<string, FilterChoice>): FilterChoice | null {
  return values[filter.id] ?? filter.startsAs;
}

/** The values for a chart's run: those of the dashboard filters linked to it. */
export function chartValues(
  dashboard: Dashboard,
  values: Record<string, FilterChoice>,
  chartId: string,
): DashboardFilterValue[] {
  return dashboard.filters.flatMap((f) => {
    const value = currentValue(f, values);
    if (!value || !f.links.some((l) => l.chartId === chartId)) {
      return [];
    }
    return [
      create(DashboardFilterValueSchema, {
        filterId: f.id,
        value: create(FilterValueSchema, { value: choiceToProto(value) }),
      }),
    ];
  });
}

/** The values that are for one of the filters, and fit its kind. */
export function keepFitting(values: Record<string, FilterChoice>, filters: DashboardFilter[]): Record<string, FilterChoice> {
  return Object.fromEntries(
    Object.entries(values).filter(([id, value]) => {
      const filter = filters.find((f) => f.id === id);
      return filter && fits(value, filter.kind);
    }),
  );
}

/** Drops links to charts or chart filters that aren't there, or are of another kind. */
function pruneLinks(draft: Dashboard) {
  for (const filter of draft.filters) {
    filter.links = filter.links.filter((l) =>
      draft.charts.some(
        (c) => c.id === l.chartId && c.filters.some((f) => f.id === l.filterId && f.kind === filter.kind),
      ),
    );
  }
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

type Answer =
  | RunDashboardChartResponse['outcome']
  | RunDocumentChartResponse['outcome']
  | RunQueryResponse['outcome'];

/** What a chart shows for the server's answer to its query. */
export function toRun(outcome: Answer, ranAt?: Timestamp): ChartRun {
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
      ranAt: ranAt && timestampMs(ranAt),
    };
  }
  if (outcome.case === 'error') {
    return { kind: 'failure', message: outcome.value.message };
  }
  return { kind: 'failure', message: 'Glint sent an empty answer. Try again.' };
}

/** A chart's fields, as the editor or a saved chart gives them. */
export type ChartFields = Omit<DashboardChart, 'id' | 'place'>;

/** A copy of a saved chart, with its filters, to put on a dashboard. */
export const fieldsOf = ({ name, description, connectionId, sql, config, filters }: SavedChart): ChartFields => ({
  title: name,
  description,
  connectionId: connectionId || null,
  sql,
  config,
  filters: filters.map((f) => ({ id: f.id, name: f.name, kind: kindFromProto(f.kind), targets: [...f.targets] })),
});

/**
 * Copies a saved chart into the draft, and runs it. It's the dashboard's own
 * from then on: changing either never changes the other. It keeps a copy of
 * the saved chart's filters.
 */
export const copySavedChart = createAsyncThunk<
  void,
  { chartId: string; box: GridBox | null },
  { state: { dashboard: DashboardState }; rejectValue: string }
>('dashboard/copySavedChart', async ({ chartId, box }, { dispatch, rejectWithValue }) => {
  let fields: ChartFields;
  try {
    const { chart } = await chartClient.getChart({ id: chartId });
    fields = fieldsOf(chart!);
  } catch (error) {
    return rejectWithValue(errorMessage(error));
  }
  const added = dispatch(chartAdded(fields, box));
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

type RunArgs = { dashboard: Dashboard; only?: string[]; refresh?: boolean };
const runArgs = (arg: Dashboard | RunArgs): RunArgs => ('dashboard' in arg ? arg : { dashboard: arg });

/**
 * Runs the saved dashboard's charts through the server, a few at a time. The
 * server reads each chart's SQL itself, and may answer with a result it kept,
 * unless refresh is set. Aborting the returned promise cancels
 * the queries still going.
 */
export const runCharts = createAsyncThunk<
  void,
  Dashboard | RunArgs,
  { state: { dashboard: DashboardState } }
>('dashboard/runCharts', async (arg, { dispatch, getState, signal }) => {
  const { dashboard, only, refresh } = runArgs(arg);
  const queue = dashboard.charts.filter((chart) => chart.connectionId && (!only || only.includes(chart.id)));
  const one = async (chartId: string) => {
    dispatch(chartRunStarted({ dashboardId: dashboard.id, chartId }));
    let run: ChartRun;
    try {
      const filters = chartValues(dashboard, getState().dashboard.values, chartId);
      const { outcome, ranAt } = await dashboardClient.runDashboardChart(
        { dashboardId: dashboard.id, chartId, filters, ...(refresh && { refresh }) },
        { signal },
      );
      run = toRun(outcome, ranAt);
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
    /** One chart was saved straight to the dashboard, which is now as the server returned it. Its old run is gone. */
    dashboardChartSaved(state, { payload }: PayloadAction<{ dashboard: Dashboard; chartId: string }>) {
      if (state.id !== payload.dashboard.id) {
        return;
      }
      state.saved = payload.dashboard;
      delete state.runs[payload.chartId];
      state.values = keepFitting(state.values, payload.dashboard.filters);
    },
    /** Its settings aren't part of what's edited, so they change on their own. */
    dashboardSettingsSaved(state, { payload }: PayloadAction<{ id: string; cacheMinutes: number | null }>) {
      if (state.saved?.id === payload.id) {
        state.saved.cacheMinutes = payload.cacheMinutes;
      }
    },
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
    /** Moves or resizes a chart or text. Others it would cover move down. */
    itemPlaced(state, { payload }: PayloadAction<{ id: string; place: Place }>) {
      if (state.draft) {
        layOut(state.draft, (items) => arrange(items, payload.id, payload.place));
      }
    },
    /** Adds empty text in a box of the grid, or at the bottom across the full width. */
    textAdded: {
      reducer(state, { payload }: PayloadAction<{ id: string; box: GridBox | null }>) {
        const draft = state.draft;
        if (draft) {
          draft.texts.push({
            id: payload.id,
            markdown: '',
            place: unplaced(newTextWidth, newTextHeight),
            padding: TextPadding.UNSPECIFIED,
          });
          settleNew(draft, payload.id, payload.box);
        }
      },
      prepare: (box: GridBox | null) => ({ payload: { id: newId(), box } }),
    },
    textWritten(state, { payload }: PayloadAction<{ id: string; markdown: string }>) {
      const text = state.draft?.texts.find((t) => t.id === payload.id);
      if (text) {
        text.markdown = payload.markdown;
      }
    },
    textPadded(state, { payload }: PayloadAction<{ id: string; padding: TextPadding }>) {
      const text = state.draft?.texts.find((t) => t.id === payload.id);
      if (text) {
        text.padding = payload.padding;
      }
    },
    /** Adds a copy of some text at the bottom. */
    textDuplicated: {
      reducer(state, { payload }: PayloadAction<{ id: string; copyId: string }>) {
        const draft = state.draft;
        const original = draft?.texts.find((t) => t.id === payload.id);
        if (draft && original) {
          const { width, height } = original.place;
          const place = placeAtBottom(placedOn(draft), width, height, minTextHeight);
          draft.texts.push({ ...original, id: payload.copyId, place });
        }
      },
      prepare: (id: string) => ({ payload: { id, copyId: newId() } }),
    },
    textRemoved(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        state.draft.texts = state.draft.texts.filter((t) => t.id !== payload);
        layOut(state.draft, floatUp);
      }
    },
    /** Adds a chart in a box of the grid, or at the bottom, at the left. */
    chartAdded: {
      reducer(state, { payload }: PayloadAction<{ id: string; fields: ChartFields; box: GridBox | null }>) {
        const draft = state.draft;
        if (draft) {
          draft.charts.push({ ...payload.fields, id: payload.id, place: unplaced(newWidth, newHeight) });
          settleNew(draft, payload.id, payload.box);
        }
      },
      prepare: (fields: ChartFields, box: GridBox | null) => ({ payload: { id: newId(), fields, box } }),
    },
    /** Takes a chart back from the editor, new or changed, with the results it ran with there. */
    chartChangedInEditor: {
      reducer(
        state,
        {
          payload,
        }: PayloadAction<{
          id: string;
          isNew: boolean;
          fields: ChartFields;
          result: QueryResult | null;
          box: GridBox | null;
        }>,
      ) {
        const draft = state.draft;
        if (!draft) {
          return;
        }
        const existing = draft.charts.find((chart) => chart.id === payload.id);
        if (existing) {
          Object.assign(existing, payload.fields);
          // Its filters may have gone, or changed kind.
          pruneLinks(draft);
        } else if (payload.isNew) {
          draft.charts.push({ ...payload.fields, id: payload.id, place: unplaced(newWidth, newHeight) });
          settleNew(draft, payload.id, payload.box);
        } else {
          return;
        }
        if (payload.result) {
          state.runs[payload.id] = { kind: 'result', result: payload.result };
        } else {
          delete state.runs[payload.id];
        }
      },
      /** A new chart has no id yet, and may have a box of the grid to go in. */
      prepare: (
        chartId: string | null,
        fields: ChartFields,
        result: QueryResult | null,
        box: GridBox | null = null,
      ) => ({
        payload: { id: chartId ?? newId(), isNew: chartId === null, fields, result, box },
      }),
    },
    chartRemoved(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        // What was below it floats up into the room.
        state.draft.charts = state.draft.charts.filter((chart) => chart.id !== payload);
        layOut(state.draft, floatUp);
        pruneLinks(state.draft);
      }
    },
    /** Adds a dashboard filter at the end of the bar, linked to nothing. */
    dashboardFilterAdded: {
      reducer(state, { payload }: PayloadAction<{ id: string; kind: Kind }>) {
        state.draft?.filters.push({
          id: payload.id,
          name: kindNames[payload.kind],
          kind: payload.kind,
          links: [],
          startsAs: null,
        });
      },
      prepare: (kind: Kind) => ({ payload: { id: crypto.randomUUID(), kind } }),
    },
    dashboardFilterRenamed(state, { payload }: PayloadAction<{ id: string; name: string }>) {
      const filter = state.draft?.filters.find((f) => f.id === payload.id);
      if (filter) {
        filter.name = payload.name;
      }
    },
    dashboardFilterStartsAs(state, { payload }: PayloadAction<{ id: string; value: FilterChoice | null }>) {
      const filter = state.draft?.filters.find((f) => f.id === payload.id);
      if (filter && (!payload.value || fits(payload.value, filter.kind))) {
        filter.startsAs = payload.value;
      }
    },
    /**
     * Links a dashboard filter to chart filters of its kind, moving them from
     * any other dashboard filter, or unlinks them. A filter still called by
     * its kind takes the name of the first chart filter it's linked to.
     */
    dashboardFilterLinked(state, { payload }: PayloadAction<{ id: string; links: FilterLink[]; linked: boolean }>) {
      const draft = state.draft;
      const filter = draft?.filters.find((f) => f.id === payload.id);
      if (!draft || !filter) {
        return;
      }
      const same = (a: FilterLink) => (b: FilterLink) => a.chartId === b.chartId && a.filterId === b.filterId;
      for (const link of payload.links) {
        for (const other of draft.filters) {
          other.links = other.links.filter((l) => !same(link)(l));
        }
        if (payload.linked) {
          const chartFilter = draft.charts
            .find((c) => c.id === link.chartId)
            ?.filters.find((f) => f.id === link.filterId);
          if (chartFilter?.kind !== filter.kind) {
            continue;
          }
          if (filter.links.length === 0 && filter.name.trim() === kindNames[filter.kind]) {
            filter.name = chartFilter.name;
          }
          filter.links.push(link);
        }
      }
    },
    /** Moves a dashboard filter left or right in the bar. */
    dashboardFilterMoved(state, { payload }: PayloadAction<{ id: string; by: -1 | 1 }>) {
      const filters = state.draft?.filters;
      const from = filters?.findIndex((f) => f.id === payload.id) ?? -1;
      const to = from + payload.by;
      if (filters && from >= 0 && to >= 0 && to < filters.length) {
        const [filter] = filters.splice(from, 1);
        filters.splice(to, 0, filter!);
      }
    },
    dashboardFilterRemoved(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        state.draft.filters = state.draft.filters.filter((f) => f.id !== payload);
      }
    },
    /** Chooses a value for a dashboard filter, for this viewing. Null puts back the one it starts as. */
    dashboardValueChosen(state, { payload }: PayloadAction<{ id: string; value: FilterChoice | null }>) {
      if (payload.value) {
        state.values[payload.id] = payload.value;
      } else {
        delete state.values[payload.id];
      }
    },
    /** Takes values from the page's address. Those that don't fit a filter are dropped once it opens. */
    dashboardValuesLoaded(state, { payload }: PayloadAction<Record<string, FilterChoice>>) {
      state.values = payload;
    },
    /** Adds a copy of a chart at the bottom, with the original's results until it runs itself. */
    chartDuplicated: {
      reducer(state, { payload }: PayloadAction<{ id: string; copyId: string }>) {
        const draft = state.draft;
        const original = draft?.charts.find((chart) => chart.id === payload.id);
        if (!draft || !original) {
          return;
        }
        const place = placeAtBottom(placedOn(draft), original.place.width, original.place.height);
        draft.charts.push({ ...original, id: payload.copyId, title: `${original.title} (copy)`.slice(0, 100), place });
        const run = state.runs[payload.id];
        if (run) {
          state.runs[payload.copyId] = run;
        }
      },
      prepare: (id: string) => ({ payload: { id, copyId: newId() } }),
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
    /**
     * Leaving the dashboard cancelled its runs, and no answer will come for
     * those still going. Forgotten, they run again where they're next shown.
     */
    chartRunsCancelled(state) {
      for (const [chartId, run] of Object.entries(state.runs)) {
        if (run.kind === 'waiting' || run.kind === 'running') {
          delete state.runs[chartId];
        }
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
          state.values = keepFitting(state.values, payload.filters);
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
        meta.arg.draft.charts.forEach((chart, i) => {
          const saved = payload.charts[i];
          const run = state.runs[chart.id];
          if (saved && run && saved.id !== chart.id) {
            state.runs[saved.id] = run;
            delete state.runs[chart.id];
          }
        });
        state.saved = payload;
        state.draft = null;
        state.values = keepFitting(state.values, payload.filters);
      })
      .addCase(runCharts.pending, (state, { meta }) => {
        const { dashboard, only } = runArgs(meta.arg);
        if (state.id !== dashboard.id) {
          return;
        }
        // A chart with no database isn't run. Its box says why.
        for (const chart of dashboard.charts.filter((c) => c.connectionId && (!only || only.includes(c.id)))) {
          state.runs[chart.id] = { kind: 'waiting' };
        }
      });
  },
});

export const {
  dashboardChartSaved,
  dashboardSettingsSaved,
  dashboardFilterAdded,
  dashboardFilterRenamed,
  dashboardFilterStartsAs,
  dashboardFilterLinked,
  dashboardFilterMoved,
  dashboardFilterRemoved,
  dashboardValueChosen,
  dashboardValuesLoaded,
  chartRunStarted,
  chartRunFinished,
  chartRunsCancelled,
  editStarted,
  editCancelled,
  dashboardNamed,
  dashboardDescribed,
  itemPlaced,
  textAdded,
  textWritten,
  textPadded,
  textDuplicated,
  textRemoved,
  chartRemoved,
  chartDuplicated,
  chartAdded,
  chartChangedInEditor,
} = dashboardSlice.actions;
export const dashboardReducer = dashboardSlice.reducer;
