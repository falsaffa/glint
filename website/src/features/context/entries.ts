import { timestampDate } from '@bufbuild/protobuf/wkt';

import { sameAttachment } from './attachments';
import {
  ContextStatus,
  ContextType,
  type ContextChart,
  type ContextConnection,
  type ContextInput,
  type ContextSegment,
  type ContextSummary,
} from '../../gen/glint/v1/context_pb';

export type EntryType = Exclude<ContextType, ContextType.UNSPECIFIED>;

/** Where an admin starts a metric from a copy of a saved chart. */
export const newMetricPath = (chartId: string) => `/context/new?chart=${chartId}`;

/** Where someone adds an entry of their own, which only their AI apps use. */
export const newOwnPath = '/context/new?for=me';

/** Where an admin defines a word that AI apps looked up, for a connection if it was one's. */
export const defineWordPath = (word: string, connectionId: string) =>
  `/context/new?${new URLSearchParams({ word, ...(connectionId && { connection: connectionId }) })}`;

/** Where a person's own entry becomes the organization's, or a suggestion for it. */
export const shareOwnPath = (id: string) => `/context/new?from=${id}`;

/** Whether an entry is one person's own, rather than the organization's. */
export const isOwn = ({ status }: Pick<ContextSummary, 'status'>) =>
  status === ContextStatus.INFERRED || status === ContextStatus.CONFIRMED;

/** The view of the Context page that has an entry. */
export const listPath = (entry: Pick<ContextSummary, 'status' | 'mine'>) =>
  !isOwn(entry) ? '/context' : entry.mine ? '/context?show=mine' : '/context?show=everyones';

/** How sure an entry is. */
export const statusLabels: Record<ContextStatus, string> = {
  [ContextStatus.UNSPECIFIED]: '',
  [ContextStatus.INFERRED]: 'Inferred',
  [ContextStatus.CONFIRMED]: 'Confirmed',
  [ContextStatus.APPROVED]: 'Approved',
};

/** What each type of entry is called, and what it's for, in the order they're shown. */
export const entryTypes: Record<EntryType, { label: string; plural: string; about: string; example: string }> = {
  [ContextType.GLOSSARY]: {
    label: 'Glossary',
    plural: 'Glossary',
    about: 'What a word means.',
    example: 'A customer whose subscription ended, and who didn’t come back within 30 days.',
  },
  [ContextType.SEGMENT]: {
    label: 'Segment',
    plural: 'Segments',
    about: 'Which rows count, as an SQL condition on a table.',
    example: 'A company that pays us now, without those on trial.',
  },
  [ContextType.METRIC]: {
    label: 'Metric',
    plural: 'Metrics',
    about: 'How a number is worked out, as a chart.',
    example: 'Paid orders less refunds, in USD.',
  },
  [ContextType.NOTE]: {
    label: 'Note',
    plural: 'Notes',
    about: 'Something else to know when querying.',
    example: 'Amounts in orders are in cents.',
  },
  [ContextType.PREFERENCE]: {
    label: 'Preference',
    plural: 'Preferences',
    about: 'How people like their answers.',
    example: 'Bar charts, not line charts.',
  },
};

export const typeList = (Object.keys(entryTypes).map(Number) as EntryType[]).sort((a, b) => a - b);

/** The names of connections, including those the user can't query. */
export type ConnectionNames = Map<string, string>;

export const namesOf = (connections: ContextConnection[]): ConnectionNames =>
  new Map(connections.map(({ id, name }) => [id, name]));

/** A connection's name, or what to call one that's gone. */
export const nameOf = (names: ConnectionNames, id: string) => names.get(id) || 'A deleted connection';

/** Where an entry applies, in a few words. */
export function placeOf({ everywhere, connectionIds }: Pick<ContextSummary, 'everywhere' | 'connectionIds'>, names: ConnectionNames) {
  if (everywhere) {
    return 'Everywhere';
  }
  return connectionIds.length > 0 ? listed(connectionIds.map((id) => nameOf(names, id))) : 'Nowhere';
}

/** Names in alphabetical order, with commas. */
export const listed = (names: string[]) => [...names].sort((a, b) => a.localeCompare(b)).join(', ');

/** What the list is narrowed to. Empty fields don't narrow it. */
export interface Narrowed {
  text: string;
  types: EntryType[];
  /** "everywhere", or a connection's ID, for what applies there. */
  place: string | null;
}

/** Whether some text has every word that was typed. */
export function hasWords(parts: string[], typed: string): boolean {
  const all = parts.join('\n').toLowerCase();
  return typed.toLowerCase().split(/\s+/).every((word) => all.includes(word));
}

/** Whether an entry has every word that was typed, and is of a chosen type and place. */
export function isWanted(entry: ContextSummary, { text, types, place }: Narrowed): boolean {
  return (
    hasWords([entry.name, ...entry.otherNames, entry.meaning], text) &&
    (types.length === 0 || types.includes(entry.type as EntryType)) &&
    (place === null || entry.everywhere || (place !== 'everywhere' && entry.connectionIds.includes(place)))
  );
}

const sameSegment = (a: ContextSegment, b: ContextSegment) =>
  a.connectionId === b.connectionId && a.table === b.table && a.condition === b.condition;
export const sameChart = (a: ContextChart, b: ContextChart) =>
  a.connectionId === b.connectionId &&
  a.query === b.query &&
  a.config === b.config &&
  a.addsUp === b.addsUp &&
  JSON.stringify(a.filters) === JSON.stringify(b.filters);
const sameList = <T>(a: T[], b: T[], same: (a: T, b: T) => boolean) =>
  a.length === b.length && a.every((item, i) => same(item, b[i]!));
const sameText = (a: string, b: string) => a === b;

/** What a version changed from the one before it, in a few words. */
export function changesFrom(before: ContextInput | undefined, after: ContextInput): string {
  if (!before) {
    return 'Added it';
  }
  const changed = [
    before.type !== after.type && 'the type',
    before.name !== after.name && 'the name',
    !sameList(before.otherNames, after.otherNames, sameText) && 'the other names',
    before.meaning !== after.meaning && 'the meaning',
    (before.everywhere !== after.everywhere || !sameList(before.connectionIds, after.connectionIds, sameText)) &&
      'where it applies',
    !sameList(before.segments, after.segments, sameSegment) && 'the conditions',
    !sameList(before.charts, after.charts, sameChart) && 'the charts',
    !sameList(before.tables, after.tables, (a, b) => a.connectionId === b.connectionId && a.table === b.table) &&
      'the tables',
    !sameList(before.attachments, after.attachments, sameAttachment) && 'the attachments',
  ].filter((what) => what !== false);
  if (changed.length === 0) {
    return 'Saved it without a change you can see';
  }
  const last = changed.pop()!;
  return `Changed ${changed.length > 0 ? `${changed.join(', ')} and ${last}` : last}`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
type Timestamp = Parameters<typeof timestampDate>[0];
export const writtenDate = (at: Timestamp | undefined) => (at ? dateFormat.format(timestampDate(at)) : '');
