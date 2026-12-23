import { Select } from '@mantine/core';
import { useEffect, useState } from 'react';

import { searchClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { Creator } from '../../gen/glint/v1/search_pb';
import { useAppSelector } from '../../store';

/** Chooses who created what's searched for: the user first, then everyone else who made something they can see. */
export function CreatorFilter({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const me = useAppSelector(({ session }) => (session.phase === 'signedIn' ? session.user.id : null));
  const [creators, setCreators] = useState<Creator[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loading = new AbortController();
    searchClient.listCreators({}, { signal: loading.signal }).then(
      ({ creators }) => setCreators(creators),
      (problem: unknown) => {
        if (!loading.signal.aborted) {
          setError(errorMessage(problem));
        }
      },
    );
    return () => loading.abort();
  }, []);

  const labelOf = ({ userId, name, email }: Creator) => {
    if (userId === me) {
      return 'Me';
    }
    return creators.some((other) => other.userId !== userId && other.name === name) ? `${name} (${email})` : name;
  };
  const people = [...creators]
    .sort((a, b) => Number(b.userId === me) - Number(a.userId === me))
    .map((creator) => ({ value: creator.userId, label: labelOf(creator) }));

  return (
    <Select
      aria-label="Created by"
      placeholder="Created by anyone"
      size="xs"
      w={190}
      data={people}
      value={value}
      onChange={onChange}
      searchable
      clearable
      nothingFoundMessage={error ?? 'Nobody by that name'}
    />
  );
}
