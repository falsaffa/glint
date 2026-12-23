import { useEffect } from 'react';
import { useLocation } from 'react-router';

import { searchClient } from '../../api/clients';
import type { Kind } from './kinds';

let recording: Promise<void> = Promise.resolve();

/** Settles once what was just opened is noted, so that a list of what was opened last has it. */
export const openedNoted = () => recording;

/**
 * Notes that the user opened something, once it has loaded, for search to list
 * under "Recently opened". Pass null until then. Each visit counts.
 */
export function useRecordOpened(kind: Kind, id: string | null) {
  const { key } = useLocation();
  useEffect(() => {
    if (!id) {
      return;
    }
    recording = (async () => {
      try {
        await searchClient.recordOpened({ kind, id });
      } catch {
        // It isn't worth interrupting anyone for.
      }
    })();
  }, [kind, id, key]);
}
