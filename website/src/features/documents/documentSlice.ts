import { create } from '@bufbuild/protobuf';
import { timestampDate } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { chartClient, documentClient, queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import {
  DashboardFilterValueSchema,
  type DashboardChart,
  type DashboardFilterValue,
} from '../../gen/glint/v1/dashboard_pb';
import { FilterValueSchema, type ChartFilter as ChartFilterMessage } from '../../gen/glint/v1/filter_pb';
import {
  LinkKind,
  LinkState,
  type Document as DocumentMessage,
  type DocumentBlock,
  type DocumentChart as ChartMessage,
} from '../../gen/glint/v1/document_pb';
import { toRun, type ChartRun } from '../dashboards/dashboardSlice';
import { dayAfter, dayBefore } from '../filters/time';
import {
  choiceFromProto,
  choiceToProto,
  describeChoice,
  kindFromProto,
  kindToProto,
  type FilterChoice,
} from '../filters/value';
import { accessFromProto, atLeast, type Access } from '../folders/foldersSlice';
import type { ChartFilter, QueryResult } from '../query/querySlice';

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
  /**
   * A new chart still being made in the chart editor. Until Done it isn't part
   * of the document: it's neither shown nor saved, and Cancel leaves it out.
   */
  pending?: boolean;
}

export type Figure = { kind: 'chart'; chart: DocumentChart };

export type RowBlock = Extract<Block, { kind: 'row' }>;

/** The most charts a document holds. */
export const maxCharts = 50;
/** A row's heights, in pixels: from 200 to 800 in steps of 40, starting at 360. */
export const rowHeights = { min: 200, max: 800, step: 40, start: 360 } as const;
/** The left figure's share of a row, in twelfths: a quarter to three quarters, half and half to start. */
export const splits = { min: 3, max: 9, start: 6 } as const;

/** What a chart is, apart from where it is in the document: what's copied in, or comes back from the editor. */
export type ChartFields = Pick<DocumentChart, 'title' | 'description' | 'connectionId' | 'sql' | 'config' | 'filters'> & {
  canQuery?: boolean;
};

/** A chart of the document's own, with an id of its own, so that a copy never shares one. */
export const newChart = (fields: ChartFields, fixedValues: FixedValue[] = []): DocumentChart => ({
  id: crypto.randomUUID(),
  caption: '',
  fixedValues,
  ...fields,
});

/** A new chart for the chart editor to make. */
export const pendingChart = (): DocumentChart => ({
  ...newChart({ title: '', description: '', connectionId: null, sql: '', config: '', filters: [] }),
  pending: true,
});

/** A row of its own for a chart, taking its whole width. */
export const newRow = (chart: DocumentChart): RowBlock => ({
  kind: 'row',
  id: crypto.randomUUID(),
  height: rowHeights.start,
  split: splits.start,
  figures: [{ kind: 'chart', chart }],
});

/** The blocks as they read: charts still being made in the editor aren't there yet, nor a row left empty without them. */
export function withoutPending(blocks: Block[]): Block[] {
  return blocks.flatMap((b) => {
    if (b.kind !== 'row' || !b.figures.some((f) => f.chart.pending)) {
      return [b];
    }
    const figures = b.figures.filter((f) => !f.chart.pending);
    return figures.length ? [{ ...b, figures }] : [];
  });
}

/** Every chart in the document, those still being made too, as the chart editor finds them. */
export const allChartsOf = (d: Document): DocumentChart[] =>
  d.blocks.flatMap((b) => (b.kind === 'row' ? b.figures.map((f) => f.chart) : []));

/** The values that still fit the chart's filters: one whose filter is gone, or is of another kind now, doesn't. */
export function valuesThatFit(values: FixedValue[], filters: ChartFilter[]): FixedValue[] {
  return values.filter(({ filterId, value }) => {
    const filter = filters.find((f) => f.id === filterId);
    return filter !== undefined && (value.kind === 'any' || value.kind === filter.kind);
  });
}

/** The days a document is about, as YYYY-MM-DD, both included. */
export type Period = { start: string; end: string };

/** A document's period as a date filter's value: from its first day through its last, whole days. */
export function periodValue({ start, end }: Period): FilterChoice {
  return {
    kind: 'date',
    time: { kind: 'absolute', from: { value: start, inclusive: true }, to: { value: dayAfter(end), inclusive: false } },
  };
}

/** Whether a value is just these days, however the end is written. */
export function isPeriod(value: FilterChoice, { start, end }: Period): boolean {
  if (value.kind !== 'date' || value.time.kind !== 'absolute') {
    return false;
  }
  const { from, to } = value.time;
  const last = to && (to.inclusive ? to.value : dayBefore(to.value));
  return from?.value === start && from.inclusive && last === end;
}

/**
 * The values a chart starts with in a document. If the document has a period
 * and the chart has one date filter with no value yet, the filter starts at
 * the period, as a document is usually about those days.
 */
export function startingAtPeriod(filters: ChartFilter[], values: FixedValue[], period: Period | null): FixedValue[] {
  const dates = filters.filter((f) => f.kind === 'date');
  const date = dates.length === 1 ? dates[0]! : null;
  if (!period || !date || values.some((v) => v.filterId === date.id)) {
    return values;
  }
  return [...values, { filterId: date.id, value: periodValue(period) }];
}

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
  /** A chart's config as JSON, to draw it. Never its SQL. */
  config: string;
  /** A chart's filters, to name its values and to choose them. */
  filters: ChartFilter[];
  /** A chart's connection, or null if it was deleted, and then it can't run. */
  connectionId: string | null;
}

/** The values a chart is shown with: a document chart's, or a linked chart's. */
export interface Shown {
  filters: ChartFilter[];
  fixedValues: FixedValue[];
}

export type Block =
  | { kind: 'text'; id: string; markdown: string }
  | { kind: 'row'; id: string; height: number; split: number; figures: Figure[] }
  | {
      kind: 'link';
      id: string;
      target: LinkTargetKind;
      targetId: string;
      shown: LinkTarget;
      /**
       * For a chart: the values it's shown with, chosen while editing and
       * kept with the link. Empty for a reader who can't open the chart.
       */
      fixedValues: FixedValue[];
    };

export interface Document {
  id: string;
  folderId: string;
  name: string;
  description: string;
  /** The days it's about, or null. */
  period: Period | null;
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
  /** The document as it's being edited, or null when it's only read. */
  draft: Document | null;
  error: string | null;
  /** Each chart's run, by its id. Kept only while the document is open. */
  runs: Record<string, ChartRun>;
}

const initialState: DocumentState = { id: null, opening: null, saved: null, draft: null, error: null, runs: {} };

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

export const filtersFromMessage = (list: ChartFilterMessage[]): ChartFilter[] =>
  list.map((f) => ({ id: f.id, name: f.name, kind: kindFromProto(f.kind), targets: [...f.targets] }));

const fixedFromMessage = (list: DashboardFilterValue[]): FixedValue[] =>
  list.flatMap((v) => {
    const value = v.value ? choiceFromProto(v.value.value) : null;
    return value ? [{ filterId: v.filterId, value }] : [];
  });

function chartFromMessage(c: ChartMessage): DocumentChart {
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    caption: c.caption,
    connectionId: c.connectionId || null,
    sql: c.sql,
    config: c.config,
    filters: filtersFromMessage(c.filters),
    fixedValues: fixedFromMessage(c.fixedValues),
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
      const { kind, targetId, target, fixedValues } = b.content.value;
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
            config: target?.config ?? '',
            filters: filtersFromMessage(target?.filters ?? []),
            connectionId: target?.connectionId || null,
          },
          fixedValues: fixedFromMessage(fixedValues),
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

/** Every chart in a document, in reading order. One still being made in the chart editor isn't part of it yet. */
export const chartsOf = (d: Document): DocumentChart[] => allChartsOf(d).filter((c) => !c.pending);

export type LinkBlock = Extract<Block, { kind: 'link' }>;

/** Every link to a chart that the reader can open, in reading order: each is shown whole. */
export const linkedChartsOf = (d: Document): LinkBlock[] =>
  d.blocks.flatMap((b) => (b.kind === 'link' && isLinkedChart(b) ? [b] : []));

/** Whether a link is to a chart the reader can open, which shows whole rather than as a card. */
export const isLinkedChart = (b: LinkBlock) => b.target === 'chart' && b.shown.state === 'open';

/** The values among these that the chart's filters still take. A chart can lose a filter after its link was saved. */
export const valuesStillUsed = ({ filters, fixedValues }: Shown): FixedValue[] =>
  fixedValues.filter((v) => filters.some((f) => f.id === v.filterId));

/** How a relative period moves: up to today, or counted from it. */
const movingAs = { last: 'up to today', this: 'up to today', previous: 'counted from today' } as const;

/**
 * A chart's fixed values in words, as "Dec 8 – Dec 14, 2026 · Region: North",
 * so that a reader knows what slice of the data they're looking at. A date
 * needs no name: it reads as one.
 */
export function fixedInWords({ filters, fixedValues }: Shown): string {
  return fixedValues
    .flatMap(({ filterId, value }) => {
      const filter = filters.find((f) => f.id === filterId);
      if (!filter) {
        return [];
      }
      const words = describeChoice(value);
      if (value.kind !== 'date') {
        return [`${filter.name}: ${words}`];
      }
      // A relative period moves as time passes, which a reader should know.
      return [value.time.kind === 'relative' ? `${words}, ${movingAs[value.time.relative]}` : words];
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

const linkKindsToProto: Record<LinkTargetKind, LinkKind> = {
  chart: LinkKind.CHART,
  dashboard: LinkKind.DASHBOARD,
  document: LinkKind.DOCUMENT,
};

const fixedToInput = (list: FixedValue[]) =>
  list.map((v) =>
    create(DashboardFilterValueSchema, {
      filterId: v.filterId,
      value: create(FilterValueSchema, { value: choiceToProto(v.value) }),
    }),
  );

function chartToInput(c: DocumentChart) {
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    caption: c.caption,
    connectionId: c.connectionId ?? '',
    sql: c.sql,
    config: c.config,
    filters: c.filters.map((f) => ({ id: f.id, name: f.name, kind: kindToProto(f.kind), targets: f.targets })),
    fixedValues: fixedToInput(c.fixedValues),
  };
}

function blockToInput(b: Block) {
  switch (b.kind) {
    case 'text':
      return { id: b.id, content: { case: 'text' as const, value: { markdown: b.markdown } } };
    case 'row':
      return {
        id: b.id,
        content: {
          case: 'row' as const,
          value: {
            height: b.height,
            split: b.split,
            figures: b.figures.map((f) => ({ content: { case: 'chart' as const, value: chartToInput(f.chart) } })),
          },
        },
      };
    case 'link':
      return {
        id: b.id,
        content: {
          case: 'link' as const,
          value: { kind: linkKindsToProto[b.target], targetId: b.targetId, fixedValues: fixedToInput(b.fixedValues) },
        },
      };
  }
}

/** What saving sends: everything people write, without what the server works out, such as a link card's item. */
/** The blocks as they're saved. Text with nothing in it isn't kept, nor a chart the editor didn't finish. */
const blocksToInput = (blocks: Block[]) =>
  withoutPending(blocks)
    .filter((b) => b.kind !== 'text' || b.markdown.trim())
    .map(blockToInput);

export function toInput({ name, description, period, tags, blocks }: Document) {
  return { name, description, period: period ?? undefined, tags, blocks: blocksToInput(blocks) };
}

/** What saving would send, as text to compare. Each change makes a new document, so it's worked out once for each. */
const written = new WeakMap<Document, string>();
function asWritten(document: Document): string {
  let text = written.get(document);
  if (text === undefined) {
    text = JSON.stringify(toInput(document));
    written.set(document, text);
  }
  return text;
}

/** Whether the draft differs from what's saved. */
export function hasDocumentChanges({ saved, draft }: DocumentState): boolean {
  return draft !== null && saved !== null && draft !== saved && asWritten(draft) !== asWritten(saved);
}

/** Whether a chart is in the saved document exactly as it is in the draft, so the server can run it. */
export function isSavedAsIs({ saved }: DocumentState, chart: DocumentChart): boolean {
  const was = saved && chartsOf(saved).find((c) => c.id === chart.id);
  return !!was && JSON.stringify(chartToInput(was)) === JSON.stringify(chartToInput(chart));
}

/** Said when a chart's database can't be queried by the person copying it, so it can't be the document's. */
export const cantCopy = 'You can’t query this chart’s database, so it can’t be copied. Ask an admin for Can query on it.';

/**
 * A copy of a saved chart, for the document: its database, SQL, config,
 * title, description, and filters as they are now. From then on the two are
 * apart. Throws what to say if it can't be copied.
 */
export async function copyOfSavedChart(chartId: string): Promise<DocumentChart> {
  let chart;
  try {
    ({ chart } = await chartClient.getChart({ id: chartId }));
  } catch (error) {
    throw new Error(errorMessage(error), { cause: error });
  }
  if (!chart || (chart.connectionId && !chart.canQuery)) {
    throw new Error(cantCopy);
  }
  return newChart({
    title: chart.name,
    description: chart.description,
    connectionId: chart.connectionId || null,
    sql: chart.sql,
    config: chart.config,
    filters: filtersFromMessage(chart.filters),
    canQuery: chart.canQuery,
  });
}

/** A copy of one of a dashboard's charts, for the document, as copyOfSavedChart makes one of a saved chart. */
export function copyOfDashboardChart(chart: DashboardChart): DocumentChart {
  if (chart.connectionId && !chart.canQuery) {
    throw new Error(cantCopy);
  }
  return newChart({
    title: chart.title,
    description: chart.description,
    connectionId: chart.connectionId || null,
    sql: chart.sql,
    config: chart.config,
    filters: filtersFromMessage(chart.filters),
    canQuery: chart.canQuery,
  });
}

/** Said when the document chosen to add a chart to can be read, but not changed. */
export const cantEdit = 'You can open this document but not edit it. Choose another, or ask its owner for Editor.';

/**
 * Adds a chart at the end of a saved document, in a row of its own, and saves
 * it. If someone saved the document meanwhile, it's read again and added to
 * that, once, so that nothing of theirs is lost. Throws what to say if it
 * can't be added.
 */
export async function addChartToDocument(documentId: string, chart: DocumentChart): Promise<Document> {
  for (let attempt = 0; ; attempt++) {
    let document: Document;
    try {
      const { document: found } = await documentClient.getDocument({ id: documentId });
      document = fromMessage(found!);
    } catch (error) {
      throw new Error(errorMessage(error), { cause: error });
    }
    if (!atLeast(document.access, 'editor')) {
      throw new Error(cantEdit);
    }
    if (chartsOf(document).length >= maxCharts) {
      throw new Error(`This document already holds ${maxCharts} charts, which is as many as a document can.`);
    }
    // Its one date filter starts at the document's period, if it has no value of its own.
    const atPeriod = { ...chart, fixedValues: startingAtPeriod(chart.filters, chart.fixedValues, document.period) };
    const changed = { ...document, blocks: [...document.blocks, newRow(atPeriod)] };
    try {
      const { document: saved } = await documentClient.updateDocument({
        id: documentId,
        version: BigInt(document.version),
        input: toInput(changed),
      });
      return fromMessage(saved!);
    } catch (error) {
      if (attempt === 0 && ConnectError.from(error).code === Code.Aborted) {
        continue;
      }
      throw new Error(errorMessage(error), { cause: error });
    }
  }
}

/** Makes a new document that holds the chart, in a row of its own. */
export async function newDocumentWithChart(folderId: string, name: string, chart: DocumentChart): Promise<Document> {
  try {
    const { document } = await documentClient.createDocument({
      folderId,
      input: { name, blocks: blocksToInput([newRow(chart)]) },
    });
    return fromMessage(document!);
  } catch (error) {
    throw new Error(errorMessage(error), { cause: error });
  }
}

/**
 * Saves a chart opened from a saved document back into it, with the values
 * chosen for its filters, keeping its caption and place. If someone saved the
 * document meanwhile, it's read again and saved into that, once. Null if the
 * chart isn't in the document any more. Throws what to say if it can't be saved.
 */
export async function saveChartToDocument(
  documentId: string,
  chartId: string,
  made: { fields: ChartFields; fixedValues: FixedValue[] },
): Promise<Document | null> {
  for (let attempt = 0; ; attempt++) {
    let document: Document;
    try {
      const { document: found } = await documentClient.getDocument({ id: documentId });
      document = fromMessage(found!);
    } catch (error) {
      throw new Error(errorMessage(error), { cause: error });
    }
    if (!atLeast(document.access, 'editor')) {
      throw new Error(cantEdit);
    }
    if (!chartsOf(document).some((c) => c.id === chartId)) {
      return null;
    }
    const blocks = document.blocks.map((b) =>
      b.kind !== 'row'
        ? b
        : {
            ...b,
            figures: b.figures.map((f) =>
              f.chart.id !== chartId
                ? f
                : {
                    ...f,
                    chart: {
                      ...f.chart,
                      ...made.fields,
                      fixedValues: valuesThatFit(made.fixedValues, made.fields.filters),
                    },
                  },
            ),
          },
    );
    try {
      const { document: saved } = await documentClient.updateDocument({
        id: documentId,
        version: BigInt(document.version),
        input: toInput({ ...document, blocks }),
      });
      return fromMessage(saved!);
    } catch (error) {
      if (attempt === 0 && ConnectError.from(error).code === Code.Aborted) {
        continue;
      }
      throw new Error(errorMessage(error), { cause: error });
    }
  }
}

export type SaveFailure = { conflict: boolean; message: string };

/**
 * Saves the draft over the document, if no one else has saved it since it was
 * opened, or with overwrite, whatever they saved.
 */
export const saveDocument = createAsyncThunk<
  Document,
  { draft: Document; overwrite?: boolean },
  { rejectValue: SaveFailure }
>('document/save', async ({ draft, overwrite = false }, { rejectWithValue }) => {
  try {
    const { document } = await documentClient.updateDocument({
      id: draft.id,
      version: BigInt(draft.version),
      input: toInput(draft),
      overwrite,
    });
    return fromMessage(document!);
  } catch (error) {
    return rejectWithValue({ conflict: ConnectError.from(error).code === Code.Aborted, message: errorMessage(error) });
  }
});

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

/**
 * Runs a chart that's only in the draft, such as a copy, with its SQL as
 * written and its fixed values. The server can't read it from the document yet.
 */
export const runUnsavedChart = createAsyncThunk<void, string, { state: { document: DocumentState } }>(
  'document/runUnsavedChart',
  async (chartId, { dispatch, getState, signal }) => {
    const { id: documentId, draft } = getState().document;
    const chart = draft && chartsOf(draft).find((c) => c.id === chartId);
    if (!documentId || !chart?.connectionId) {
      return;
    }
    dispatch(chartRunStarted({ documentId, chartId }));
    let run: ChartRun;
    try {
      const filters = chart.fixedValues.flatMap(({ filterId, value }) => {
        const filter = chart.filters.find((f) => f.id === filterId);
        return filter ? [{ targets: filter.targets, name: filter.name, value: choiceToProto(value) }] : [];
      });
      const { outcome } = await queryClient.runQuery(
        { connectionId: chart.connectionId, sql: chart.sql, filters },
        { signal },
      );
      run = toRun(outcome);
    } catch (error) {
      run = { kind: 'failure', message: errorMessage(error) };
    }
    if (!signal.aborted) {
      dispatch(chartRunFinished({ documentId, chartId, run }));
    }
  },
);

/**
 * Runs a linked chart, the saved one as it is now, through the chart itself
 * with the reader's own access, and the values chosen for it here. Its run is
 * kept by the link's id, since a document can link to one chart twice.
 */
export const runLinkedChart = createAsyncThunk<void, string, { state: { document: DocumentState } }>(
  'document/runLinkedChart',
  async (blockId, { dispatch, getState, signal }) => {
    const linkNow = () => {
      const { draft, saved } = getState().document;
      return (draft ?? saved)?.blocks.find((b): b is LinkBlock => b.id === blockId && b.kind === 'link');
    };
    const documentId = getState().document.id;
    const link = linkNow();
    if (!documentId || !link || !isLinkedChart(link)) {
      return;
    }
    const chartId = blockId;
    const values = valuesStillUsed({ filters: link.shown.filters, fixedValues: link.fixedValues });
    dispatch(chartRunStarted({ documentId, chartId }));
    let run: ChartRun;
    try {
      const filters = values.map((v) => ({ filterId: v.filterId, value: choiceToProto(v.value) }));
      const { outcome } = await chartClient.runChart({ chartId: link.targetId, filters }, { signal });
      run = toRun(outcome);
    } catch (error) {
      run = { kind: 'failure', message: errorMessage(error) };
    }
    // Values chosen while it ran have a run of their own coming.
    const now = linkNow();
    const valuesNow = now && valuesStillUsed({ filters: now.shown.filters, fixedValues: now.fixedValues });
    const same = JSON.stringify(valuesNow) === JSON.stringify(values);
    if (!signal.aborted && same) {
      dispatch(chartRunFinished({ documentId, chartId, run }));
    }
  },
);

type ForChart = { documentId: string; chartId: string };

const documentSlice = createSlice({
  name: 'document',
  initialState,
  reducers: {
    editStarted(state) {
      state.draft = state.saved;
    },
    /** Drops every change since Edit. */
    editCancelled(state) {
      state.draft = null;
    },
    documentNamed(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        state.draft.name = payload;
      }
    },
    documentDescribed(state, { payload }: PayloadAction<string>) {
      if (state.draft) {
        state.draft.description = payload;
      }
    },
    documentPeriodChanged(state, { payload }: PayloadAction<Period | null>) {
      if (state.draft) {
        state.draft.period = payload;
      }
    },
    /** One of its charts was saved into it from the chart editor, so the document is as saved now, and the chart runs again. */
    documentChartSaved(state, { payload }: PayloadAction<{ document: Document; chartId: string }>) {
      if (state.id === payload.document.id) {
        state.saved = payload.document;
        delete state.runs[payload.chartId];
      }
    },
    /**
     * Takes a chart back from the chart editor on Done, new or changed, with
     * the values chosen there, and the results it ran with if they're the
     * chart's as the document shows it.
     */
    documentChartChanged(
      state,
      {
        payload,
      }: PayloadAction<{ chartId: string; fields: ChartFields; fixedValues: FixedValue[]; result: QueryResult | null }>,
    ) {
      const chart = state.draft && allChartsOf(state.draft).find((c) => c.id === payload.chartId);
      if (!chart) {
        return;
      }
      Object.assign(chart, payload.fields);
      chart.fixedValues = valuesThatFit(payload.fixedValues, payload.fields.filters);
      delete chart.pending;
      if (payload.result) {
        state.runs[chart.id] = { kind: 'result', result: payload.result };
      } else {
        delete state.runs[chart.id];
      }
    },
    /** The body, as the editor has it now. */
    documentWritten(state, { payload }: PayloadAction<Block[]>) {
      if (state.draft) {
        state.draft.blocks = payload;
      }
    },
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
    /** A chart's values changed, so its run is out of date, and it runs again when asked. */
    chartRunDropped(state, { payload }: PayloadAction<ForChart>) {
      if (state.id === payload.documentId) {
        delete state.runs[payload.chartId];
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
        state.draft = null;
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
      })
      .addCase(saveDocument.fulfilled, (state, { payload, meta }) => {
        if (state.id !== payload.id) {
          return;
        }
        // Charts and links keep their order, so new ones' results move to the ids the server gave them.
        const moveRuns = (before: { id: string }[], after: { id: string }[]) =>
          after.forEach((saved, i) => {
            const id = before[i]?.id;
            const run = id && state.runs[id];
            if (id && run && saved.id !== id) {
              state.runs[saved.id] = run;
              delete state.runs[id];
            }
          });
        moveRuns(chartsOf(meta.arg.draft), chartsOf(payload));
        moveRuns(linkedChartsOf(meta.arg.draft), linkedChartsOf(payload));
        state.saved = payload;
        state.draft = null;
      });
  },
});

export const {
  chartQueued,
  chartRunStarted,
  chartRunFinished,
  chartRunDropped,
  chartRunsCancelled,
  documentChartChanged,
  documentChartSaved,
  documentDescribed,
  documentPeriodChanged,
  documentNamed,
  documentWritten,
  editCancelled,
  editStarted,
} = documentSlice.actions;
export const documentReducer = documentSlice.reducer;
