import type { MessageInitShape } from '@bufbuild/protobuf';

import { ContextType, type ContextInput, type ContextInputSchema } from '../../gen/glint/v1/context_pb';
import type { ChartFilter } from '../query/querySlice';
import { kindFromProto, kindToProto } from '../filters/value';
import type { EntryType } from './entries';

/** An entry while it's edited. It keeps what other types need, in case the type is changed back. */
export interface EntryDraft {
  type: EntryType;
  name: string;
  otherNames: string[];
  meaning: string;
  /** Null until someone chooses, since neither can be assumed. */
  everywhere: boolean | null;
  connectionIds: string[];
  segments: SegmentDraft[];
  charts: ChartDraft[];
  tables: TableRef[];
}

/** A segment's condition. Its key tells it from others while its connection changes. */
export interface SegmentDraft {
  key: number;
  connectionId: string;
  table: string;
  condition: string;
}

export interface ChartDraft {
  key: number;
  connectionId: string;
  sql: string;
  config: string;
  filters: ChartFilter[];
  addsUp: boolean;
}

export interface TableRef {
  connectionId: string;
  table: string;
}

let lastKey = 0;
export const newKey = () => ++lastKey;

export const emptyDraft = (): EntryDraft => ({
  type: ContextType.GLOSSARY,
  name: '',
  otherNames: [],
  meaning: '',
  everywhere: null,
  connectionIds: [],
  segments: [],
  charts: [],
  tables: [],
});

type StoredFilter = ContextInput['charts'][number]['filters'][number];
export const filtersFrom = (filters: StoredFilter[]): ChartFilter[] =>
  filters.map(({ id, name, kind, targets }) => ({ id, name, kind: kindFromProto(kind), targets: [...targets] }));

export const draftFrom = (entry: ContextInput): EntryDraft => ({
  type: entry.type as EntryType,
  name: entry.name,
  otherNames: [...entry.otherNames],
  meaning: entry.meaning,
  everywhere: entry.everywhere,
  connectionIds: [...entry.connectionIds],
  segments: entry.segments.map(({ connectionId, table, condition }) => ({ key: newKey(), connectionId, table, condition })),
  charts: entry.charts.map(({ connectionId, sql, config, filters, addsUp }) => ({
    key: newKey(),
    connectionId,
    sql,
    config,
    filters: filtersFrom(filters),
    addsUp,
  })),
  tables: entry.tables.map(({ connectionId, table }) => ({ connectionId, table })),
});

/** What saving sends: only what the chosen type has. The server checks it, and says what's missing. */
export function toInput(draft: EntryDraft) {
  const { type, name, otherNames, meaning, connectionIds, segments, charts, tables } = draft;
  const everywhere = draft.everywhere === true;
  const connections = everywhere ? [] : connectionIds;
  return {
    type,
    name: name.trim(),
    otherNames,
    meaning: meaning.trim(),
    everywhere,
    connectionIds: connections,
    segments:
      type === ContextType.SEGMENT
        ? segments.map(({ connectionId, table, condition }) => ({ connectionId, table, condition }))
        : [],
    charts:
      type === ContextType.METRIC
        ? charts.map(({ connectionId, sql, config, filters, addsUp }) => ({
            connectionId,
            sql,
            config,
            filters: filters.map((f) => ({ ...f, kind: kindToProto(f.kind) })),
            addsUp,
          }))
        : [],
    // A note's tables go with the connections it applies to.
    tables:
      type === ContextType.NOTE ? tables.filter((t) => everywhere || connections.includes(t.connectionId)) : [],
  } satisfies MessageInitShape<typeof ContextInputSchema>;
}

/** Adds a connection that an entry has SQL for to those it applies on, so that they never disagree. */
export function withConnection(draft: EntryDraft, connectionId: string): EntryDraft {
  if (draft.everywhere !== false || !connectionId || draft.connectionIds.includes(connectionId)) {
    return draft;
  }
  return { ...draft, connectionIds: [...draft.connectionIds, connectionId] };
}

/** The first connection without SQL yet: one that the entry applies to, if any. */
export function nextConnection(draft: EntryDraft, taken: string[], all: string[]): string {
  const free = (ids: string[]) => ids.find((id) => !taken.includes(id));
  return (draft.everywhere === false && free(draft.connectionIds)) || free(all) || '';
}
