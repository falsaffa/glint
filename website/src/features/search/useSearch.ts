import { useEffect, useState } from 'react';

import { searchClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { SearchResult } from '../../gen/glint/v1/search_pb';
import type { Kind } from './kinds';
import { openedNoted } from './useRecordOpened';

export interface SearchFilters {
  /** Empty means all. */
  kinds: Kind[];
  /** Null means anyone. */
  createdBy: string | null;
}

export interface Found {
  /** What was asked for, to tell whether this is out of date. */
  key: string;
  heading: 'Recently opened' | 'Recently changed' | null;
  results: SearchResult[];
  /** How many matched in all. */
  total: number;
  error: string | null;
}

/** How long to wait after a key is pressed, in milliseconds. */
const typingPause = 150;

/**
 * Searches as the user types. Until an answer arrives, the last one stays, and
 * `current` is false. Without a query or filters, it finds what the user opened
 * last, or what changed last if that's nothing.
 */
export function useSearch(text: string, { kinds, createdBy }: SearchFilters) {
  const [found, setFound] = useState<Found | null>(null);
  const [attempt, setAttempt] = useState(0);
  const query = text.trim();
  const key = JSON.stringify([query, kinds, createdBy, attempt]);

  useEffect(() => {
    const [query, kinds, createdBy] = JSON.parse(key) as [string, Kind[], string | null, number];
    const searching = new AbortController();
    const { signal } = searching;
    const search = async (): Promise<Omit<Found, 'key' | 'error'>> => {
      if (!query && kinds.length === 0 && !createdBy) {
        await openedNoted();
        const { results } = await searchClient.listRecentlyOpened({}, { signal });
        if (results.length > 0) {
          return { heading: 'Recently opened', results, total: results.length };
        }
      }
      const { results, total } = await searchClient.search({ query, kinds, createdById: createdBy ?? '' }, { signal });
      return { heading: query ? null : 'Recently changed', results, total };
    };
    const timer = setTimeout(
      () => {
        search()
          .then((answer) => ({ ...answer, error: null }))
          .catch((problem: unknown) => ({ heading: null, results: [], total: 0, error: errorMessage(problem) }))
          .then((answer) => {
            if (!signal.aborted) {
              setFound({ key, ...answer });
            }
          });
      },
      query ? typingPause : 0,
    );
    return () => {
      clearTimeout(timer);
      searching.abort();
    };
  }, [key]);

  return { found, current: found?.key === key, retry: () => setAttempt((n) => n + 1) };
}
