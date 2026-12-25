import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { useEffect, useState } from 'react';

import { auditClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { AuditKind, type AuditEvent } from '../../gen/glint/v1/audit_pb';
import { decodeTime } from '../filters/time';
import { momentsOf } from './period';
import { kinds, type KindName } from './wording';

/** Which entries to list, as the page's address has them. Empty is no limit. */
export interface Filters {
  /** A user's ID. */
  who: string;
  /** With who, also what others did to them. */
  about: boolean;
  kind: string;
  /** A period, as encodeTime writes it. */
  when: string;
  search: string;
}

interface Entries {
  /** What was asked for, to tell whether these are out of date. */
  key: string;
  /** Newest first, as far back as they've been loaded. */
  events: AuditEvent[];
  /** Whether there are older ones to load. */
  more: boolean;
  /** Why the newest couldn't be loaded. */
  error: string | null;
  older: 'waiting' | 'loading' | { error: string };
}

function list({ who, about, kind, when, search }: Filters, before: string, signal?: AbortSignal) {
  const { from, to } = momentsOf(decodeTime(when) ?? { kind: 'all' }, new Date());
  return auditClient.listAuditEvents(
    {
      before,
      userId: who,
      includeAbout: about,
      kind: kind in kinds ? kinds[kind as KindName].kind : AuditKind.UNSPECIFIED,
      from: from ? timestampFromDate(from) : undefined,
      to: to ? timestampFromDate(to) : undefined,
      search,
    },
    { signal },
  );
}

/** Lists entries, a page at a time. When the filters change, the last ones stay until the new ones arrive. */
export function useEntries(filters: Filters) {
  const [entries, setEntries] = useState<Entries | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([filters, attempt]);

  useEffect(() => {
    const loading = new AbortController();
    const [asked] = JSON.parse(key) as [Filters, number];
    list(asked, '', loading.signal)
      .then(({ events, more }) => ({ events, more, error: null }))
      .catch((failure: unknown) => ({ events: [], more: false, error: errorMessage(failure) }))
      .then((answer) => {
        if (!loading.signal.aborted) {
          setEntries({ key, ...answer, older: 'waiting' });
        }
      });
    return () => loading.abort();
  }, [key]);

  const loadOlder = async () => {
    const oldest = entries?.events.at(-1)?.id;
    if (!oldest) {
      return;
    }
    // Unless the list has started over since.
    const update = (change: (now: Entries) => Partial<Entries>) =>
      setEntries((now) => (now && now.key === key && now.events.at(-1)?.id === oldest ? { ...now, ...change(now) } : now));
    update(() => ({ older: 'loading' }));
    try {
      const { events, more } = await list(filters, oldest);
      update((now) => ({ events: [...now.events, ...events], more, older: 'waiting' }));
    } catch (failure) {
      update(() => ({ older: { error: errorMessage(failure) } }));
    }
  };

  return { entries, current: entries?.key === key, loadOlder, reload: () => setAttempt((n) => n + 1) };
}
