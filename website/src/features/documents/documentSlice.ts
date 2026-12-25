import { timestampDate } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { documentClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import {
  LinkKind,
  LinkState,
  type Document as DocumentMessage,
  type DocumentBlock,
  type DocumentChart as ChartMessage,
} from '../../gen/glint/v1/document_pb';
import { toRun, type ChartRun } from '../dashboards/dashboardSlice';
import { choiceFromProto, describeChoice, kindFromProto, type FilterChoice } from '../filters/value';
import { accessFromProto, type Access } from '../folders/foldersSlice';
import type { ChartFilter } from '../query/querySlice';

/** A value for one of a chart's own filters, kept in the document. */
export interface FixedValue {
  filterId: string;
  value: FilterChoice;
}

/** A chart in a document: a copy that belongs to it, with the values chosen for its filters. */
export interface DocumentChart {
  id: string;
  title: string;
  description: string;
  /** Inline Markdown, under the chart. */
  caption: string;
  /** Null if its connection was deleted. */
  connectionId: string | null;
  /** Empty for the Viewer role, which never sees SQL. */
  sql: string;
  /** The chart config as JSON, as saved. */
  config: string;
  filters: ChartFilter[];
  fixedValues: FixedValue[];
  /** False when the user can't query its database, so its SQL can't change. */
  canQuery?: boolean;
}

export type Figure = { kind: 'chart'; chart: DocumentChart };

export type LinkTargetKind = 'chart' | 'dashboard' | 'document';

/** A link card's item, as the reader may see it. */
export interface LinkTarget {
  /** Open, or only that it's there: no access, or deleted. */
  state: 'open' | 'no-access' | 'deleted';
  name: string;
  description: string;
  /** Empty when the reader can't see its folder. */
  folderName: string;
  /** A chart config's type, for a chart. */
  chartType: string;
}

export type Block =
  | { kind: 'text'; id: string; markdown: string }
  | { kind: 'row'; id: string; height: number; split: number; figures: Figure[] }
  | { kind: 'link'; id: string; target: LinkTargetKind; targetId: string; shown: LinkTarget };

export interface Document {
  id: string;
  folderId: string;
  name: string;
  description: string;
  /** The days it's about, as YYYY-MM-DD, or null. */
  period: { start: string; end: string } | null;
  tags: string[];
  version: number;
  createdBy: string;
  /** The AI app it was made with, or empty. */
  createdWith: string;
  updatedBy: string;
  /** In milliseconds, so the store holds only plain values. */
  updatedAt: number | null;
  /** From top to bottom. */
  blocks: Block[];
  access: Access;
  /** None means it was shared with the user on its own, and folderId is empty. */
  folderAccess: Access;
}

export interface DocumentState {
  /** The document being opened or shown. */
  id: string | null;
  /** The latest request to open it. Answers to older ones don't count. */
  opening: string | null;
  saved: Document | null;
  error: string | null;
  /** Each chart's run, by its id. Kept only while the document is open. */
  runs: Record<string, ChartRun>;
}

const initialState: DocumentState = { id: null, opening: null, saved: null, error: null, runs: {} };

/** How many charts' queries run at once, so a long document doesn't flood the database. */
export const runningAtOnce = 4;

const linkKinds: Partial<Record<LinkKind, LinkTargetKind>> = {
  [LinkKind.CHART]: 'chart',
  [LinkKind.DASHBOARD]: 'dashboard',
  [LinkKind.DOCUMENT]: 'document',
};

const linkStates: Partial<Record<LinkState, LinkTarget['state']>> = {
  [LinkState.OPEN]: 'open',
  [LinkState.NO_ACCESS]: 'no-access',
  [LinkState.DELETED]: 'deleted',
};

function chartFromMessage(c: ChartMessage): DocumentChart {
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    caption: c.caption,
    connectionId: c.connectionId || null,
    sql: c.sql,
    config: c.config,
    filters: c.filters.map((f) => ({ id: f.id, name: f.name, kind: kindFromProto(f.kind), targets: [...f.targets] })),
    fixedValues: c.fixedValues.flatMap((v) => {
      const value = v.value ? choiceFromProto(v.value.value) : null;
      return value ? [{ filterId: v.filterId, value }] : [];
    }),
    canQuery: c.canQuery,
  };
}

function blockFromMessage(b: DocumentBlock): Block[] {
  switch (b.content.case) {
    case 'text':
      return [{ kind: 'text', id: b.id, markdown: b.content.value.markdown }];
    case 'row': {
      const { height, split, figures } = b.content.value;
      return [
        {
          kind: 'row',
          id: b.id,
          height,
          split,
          figures: figures.flatMap((f): Figure[] =>
            f.content.case === 'chart' ? [{ kind: 'chart', chart: chartFromMessage(f.content.value) }] : [],
          ),
        },
      ];
    }
    case 'link': {
      const { kind, targetId, target } = b.content.value;
      const shown = linkKinds[kind];
      if (!shown) {
        return [];
      }
      return [
        {
          kind: 'link',
          id: b.id,
          target: shown,
          targetId,
          shown: {
            state: (target && linkStates[target.state]) ?? 'deleted',
            name: target?.name ?? '',
            description: target?.description ?? '',
            folderName: target?.folderName ?? '',
            chartType: target?.chartType ?? '',
          },
        },
      ];
    }
  }
  return [];
}

export function fromMessage(d: DocumentMessage): Document {
  return {
    id: d.id,
    folderId: d.folderId,
    name: d.name,
    description: d.description,
    period: d.period ? { start: d.period.start, end: d.period.end || d.period.start } : null,
    tags: [...d.tags],
    version: Number(d.version),
    createdBy: d.createdBy,
    createdWith: d.createdWith,
    updatedBy: d.updatedBy,
    updatedAt: d.updatedAt ? timestampDate(d.updatedAt).getTime() : null,
    blocks: d.blocks.flatMap(blockFromMessage),
    access: accessFromProto(d.access),
    folderAccess: accessFromProto(d.folderAccess),
  };
}

/** Every chart in a document, in reading order. */
export const chartsOf = (d: Document): DocumentChart[] =>
  d.blocks.flatMap((b) => (b.kind === 'row' ? b.figures.map((f) => f.chart) : []));

/**
 * A chart's fixed values in words, as "Dec 8 – Dec 14, 2026 · Region: North",
 * so that a reader knows what slice of the data they're looking at. A date
 * needs no name: it reads as one.
 */
export function fixedInWords({ filters, fixedValues }: DocumentChart): string {
  return fixedValues
    .flatMap(({ filterId, value }) => {
      const filter = filters.find((f) => f.id === filterId);
      if (!filter) {
        return [];
      }
      const words = describeChoice(value);
      return [value.kind === 'date' ? words : `${filter.name}: ${words}`];
    })
    .join(' · ');
}

const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const dayInMonth = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A document's period in words: "Dec 14, 2026", or "Dec 1 – Dec 7, 2026". */
export function periodInWords({ start, end }: { start: string; end: string }): string {
  const from = new Date(`${start}T00:00:00Z`);
  const to = new Date(`${end}T00:00:00Z`);
  if (start === end) {
    return dayFormat.format(from);
  }
  const first = start.slice(0, 4) === end.slice(0, 4) ? dayInMonth.format(from) : dayFormat.format(from);
  return `${first} – ${dayFormat.format(to)}`;
}

export const openDocument = createAsyncThunk<Document, string, { rejectValue: string }>(
  'document/open',
  async (id, { rejectWithValue, signal }) => {
    try {
      const { document } = await documentClient.getDocument({ id }, { signal });
      return fromMessage(document!);
    } catch (error) {
      return rejectWithValue(errorMessage(error));
    }
  },
);

/**
 * Runs one of the saved document's charts through the server, which reads its
 * SQL and fixed values itself. Aborting it cancels the query.
 */
export const runDocumentChart = createAsyncThunk<
  void,
  { documentId: string; chartId: string },
  { state: { document: DocumentState } }
>('document/runChart', async ({ documentId, chartId }, { dispatch, signal }) => {
  dispatch(chartRunStarted({ documentId, chartId }));
  let run: ChartRun;
  try {
    const { outcome } = await documentClient.runDocumentChart({ documentId, chartId }, { signal });
    run = toRun(outcome);
  } catch (error) {
    run = { kind: 'failure', message: errorMessage(error) };
  }
  // A cancelled run's answer is for a page that's gone.
  if (!signal.aborted) {
    dispatch(chartRunFinished({ documentId, chartId, run }));
  }
});

type ForChart = { documentId: string; chartId: string };

const documentSlice = createSlice({
  name: 'document',
  initialState,
  reducers: {
    /** The chart came near the screen, and waits for its turn to run. */
    chartQueued(state, { payload }: PayloadAction<ForChart>) {
      if (state.id === payload.documentId && !state.runs[payload.chartId]) {
        state.runs[payload.chartId] = { kind: 'waiting' };
      }
    },
    chartRunStarted(state, { payload }: PayloadAction<ForChart>) {
      if (state.id === payload.documentId) {
        state.runs[payload.chartId] = { kind: 'running' };
      }
    },
    chartRunFinished(state, { payload }: PayloadAction<ForChart & { run: ChartRun }>) {
      if (state.id === payload.documentId) {
        state.runs[payload.chartId] = payload.run;
      }
    },
    /** The page closed, so runs that hadn't finished never will. */
    chartRunsCancelled(state) {
      for (const [id, run] of Object.entries(state.runs)) {
        if (run.kind === 'waiting' || run.kind === 'running') {
          delete state.runs[id];
        }
      }
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(openDocument.pending, (state, { meta }) => {
        // Another document's runs mean nothing here.
        if (state.id !== meta.arg) {
          state.saved = null;
        }
        state.id = meta.arg;
        state.opening = meta.requestId;
        state.error = null;
        state.runs = {};
      })
      .addCase(openDocument.fulfilled, (state, { payload, meta }) => {
        if (state.opening === meta.requestId) {
          state.opening = null;
          state.saved = payload;
        }
      })
      .addCase(openDocument.rejected, (state, { payload, meta }) => {
        if (state.opening === meta.requestId) {
          state.opening = null;
          // Cancelled because the page closed: nothing to say.
          if (!meta.aborted) {
            state.error = payload ?? 'This document couldn’t be opened.';
          }
        }
      });
  },
});

export const { chartQueued, chartRunStarted, chartRunFinished, chartRunsCancelled } = documentSlice.actions;
export const documentReducer = documentSlice.reducer;
