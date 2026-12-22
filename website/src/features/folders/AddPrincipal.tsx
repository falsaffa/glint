import { Button, Group, Select, Stack, Text } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useEffect, useState } from 'react';

import { folderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { accessName, type Access } from './foldersSlice';
import { PrincipalAvatar } from './PrincipalAvatar';
import { byKind, principalFromProto, principalKey, type Principal } from './sharing';

interface Props {
  /** Those already listed, who aren't offered again. */
  taken: Set<string>;
  /** The levels to offer someone, or nothing to add them without a level. */
  offered?: (principal: Principal) => Access[];
  onAdd: (principal: Principal, level: Access) => void;
}

/** Searches for a user or group, and adds them, at a level if there are levels. */
export function AddPrincipal({ taken, offered, onAdd }: Props) {
  const [search, setSearch] = useState('');
  const [debounced] = useDebouncedValue(search, 200);
  const [found, setFound] = useState<Principal[]>([]);
  const [chosen, setChosen] = useState<Principal | null>(null);
  const [level, setLevel] = useState<Access>('viewer');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    folderClient.searchPrincipals({ query: debounced }).then(
      (res) => {
        if (current) {
          setFound(res.principals.map(principalFromProto));
          setError(null);
        }
      },
      (failure: unknown) => current && setError(errorMessage(failure)),
    );
    return () => {
      current = false;
    };
  }, [debounced]);

  const options = found.filter((p) => !taken.has(principalKey(p)));
  // Keep the chosen one in the list, so the box can still show its name after a new search.
  const data = [...(chosen && !options.some((p) => principalKey(p) === principalKey(chosen)) ? [chosen] : []), ...options];
  // Groups first, then users, as in the list of who has access.
  const { groups, users } = byKind(data.map((principal) => ({ principal })));
  const option = ({ principal: p }: { principal: Principal }) => ({
    value: principalKey(p),
    label: p.email ? `${p.name} (${p.email})` : p.name,
  });
  const grouped = [
    ...(groups.length ? [{ group: 'Groups', items: groups.map(option) }] : []),
    ...(users.length ? [{ group: 'Users', items: users.map(option) }] : []),
  ];
  const levelsOffered = chosen && offered ? offered(chosen) : ['viewer' as const];
  const levelShown = levelsOffered.includes(level) ? level : (levelsOffered[0] ?? 'viewer');

  return (
    <Stack gap={4}>
      <Group align="flex-end" wrap="nowrap">
        <Select
          label="Add people or groups"
          placeholder="Search by name or email"
          style={{ flex: 1 }}
          searchable
          clearable
          searchValue={search}
          onSearchChange={setSearch}
          // The server has searched already.
          filter={({ options: all }) => all}
          nothingFoundMessage="Nobody found"
          data={grouped}
          renderOption={({ option: o }) => {
            const p = data.find((d) => principalKey(d) === o.value);
            return (
              <Group gap="sm" wrap="nowrap">
                {p && <PrincipalAvatar principal={p} size={26} />}
                <div>
                  <Text size="sm">{p?.name ?? o.label}</Text>
                  <Text size="xs" c="dimmed">
                    {p?.kind === 'group' ? 'Group' : p?.email ? `User · ${p.email}` : 'User'}
                  </Text>
                </div>
              </Group>
            );
          }}
          value={chosen ? principalKey(chosen) : null}
          onChange={(key) => setChosen(data.find((p) => principalKey(p) === key) ?? null)}
        />
        {offered && (
          <Select
            aria-label="Access to add"
            w={130}
            data={levelsOffered.map((l) => ({ value: l, label: accessName[l] }))}
            value={levelShown}
            allowDeselect={false}
            onChange={(l) => l && setLevel(l as Access)}
          />
        )}
        <Button
          variant="default"
          disabled={!chosen}
          onClick={() => {
            if (chosen) {
              onAdd(chosen, levelShown);
              setChosen(null);
              setSearch('');
            }
          }}
        >
          Add
        </Button>
      </Group>
      {error && (
        <Text size="xs" c="red">
          {error}
        </Text>
      )}
    </Stack>
  );
}
