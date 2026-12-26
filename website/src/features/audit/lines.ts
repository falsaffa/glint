import { timestampMs } from '@bufbuild/protobuf/wkt';

import { AuditKind, type AuditEvent } from '../../gen/glint/v1/audit_pb';

export const timeOf = ({ at }: AuditEvent) => (at ? timestampMs(at) : 0);

/** A line in the log: an entry, or all the queries that opening one dashboard ran. */
export interface Line {
  /** Its newest entry's, so it stays the same as older ones load. */
  id: string;
  /** Newest first. */
  events: AuditEvent[];
}

export interface Day {
  /** Its first moment, in milliseconds since 1970. */
  start: number;
  lines: Line[];
}

/** Queries further apart than this, in milliseconds, are from another visit. */
const apart = 60_000;

/** Queries with the same key, close together, were run for the same thing by the same person from the same place. */
function visitOf({ kind, actor, app, ip, browser, query }: AuditEvent) {
  return kind === AuditKind.QUERIES && query?.for?.id
    ? JSON.stringify([actor?.id, app, ip, browser, query.for.kind, query.for.id])
    : null;
}

/** Puts entries, newest first, into days, with one line for the queries of each visit to a chart or dashboard. */
export function days(events: AuditEvent[]): Day[] {
  const all: Day[] = [];
  let visits = new Map<string, Line>();
  for (const event of events) {
    const at = timeOf(event);
    const start = new Date(at).setHours(0, 0, 0, 0);
    let day = all.at(-1);
    if (day?.start !== start) {
      day = { start, lines: [] };
      all.push(day);
      visits = new Map();
    }
    const visit = visitOf(event);
    const line = visit === null ? undefined : visits.get(visit);
    if (line && timeOf(line.events.at(-1)!) - at <= apart) {
      line.events.push(event);
      continue;
    }
    const added = { id: event.id, events: [event] };
    day.lines.push(added);
    if (visit !== null) {
      visits.set(visit, added);
    }
  }
  return all;
}

/** Names a day: "Today", "Yesterday", or "Monday, December 21". */
export function dayName(start: number, now: number) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (start === today.getTime()) {
    return 'Today';
  }
  const thisYear = today.getFullYear();
  today.setDate(today.getDate() - 1);
  if (start === today.getTime()) {
    return 'Yesterday';
  }
  const day = new Date(start);
  return day.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: day.getFullYear() === thisYear ? undefined : 'numeric',
  });
}
