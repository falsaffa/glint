import { useLocalStorage } from '@mantine/hooks';
import { useEffect, useState } from 'react';

import { queryClient } from '../../api/clients';
import { readingFrom, type StepsReading } from './steps';

/**
 * Whether this person shows MongoDB queries as steps, for every chart they
 * open. It's kept in their browser, and isn't part of any chart.
 */
export function useMultiStep(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useLocalStorage({ key: 'glint.multiStepAggregates', defaultValue: false, getInitialValueInEffect: false });
  return [on, setOn];
}

/**
 * The query's steps, read by the server once typing pauses, as filters are.
 * Null until the first reading, or when off. A reading stays while the next is
 * asked for, so the strip doesn't flicker as people type.
 */
export function useSteps(connectionId: string | null, query: string, on: boolean): StepsReading | null {
  const [reading, setReading] = useState<StepsReading | null>(null);
  useEffect(() => {
    if (!on || !query.trim()) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      queryClient
        .readSteps({ connectionId: connectionId ?? '', query }, { signal: controller.signal })
        .then((answer) => setReading(readingFrom(query, answer)))
        .catch(() => {
          // Aborted, or the server can't say: the strip keeps what it had.
        });
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [connectionId, query, on]);
  return on && query.trim() ? reading : null;
}
