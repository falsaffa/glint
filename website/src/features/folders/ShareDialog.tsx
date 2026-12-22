import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Loader,
  Modal,
  Select,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useEffect, useState } from 'react';

import { folderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { accessFromProto, accessName, accessToProto, atLeast, type Access } from './foldersSlice';
import { principalFromProto, principalKey, principalToProto, roleCap, type Principal } from './sharing';

interface Grant {
  principal: Principal;
  level: Access;
}

interface Inherited extends Grant {
  folderName: string;
}

interface Loaded {
  grants: Grant[];
  inherited: Inherited[];
  owner: Principal | null;
  myFolder: boolean;
}

const levels: Access[] = ['viewer', 'editor', 'admin'];

interface Props {
  folder: { id: string; name: string };
  onClose: () => void;
}

/** Shows who has access to a folder, and lets its Admins change that. */
export function ShareDialog({ folder, onClose }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    folderClient.getFolderGrants({ folderId: folder.id }).then(
      (res) =>
        setLoaded({
          grants: res.grants.map((g) => ({ principal: principalFromProto(g.principal), level: accessFromProto(g.level) })),
          inherited: res.inherited.map((g) => ({
            principal: principalFromProto(g.principal),
            level: accessFromProto(g.level),
            folderName: g.folderName,
          })),
          owner: res.owner ? principalFromProto(res.owner) : null,
          myFolder: res.myFolder,
        }),
      (failure: unknown) => setLoadError(errorMessage(failure)),
    );
  }, [folder.id]);

  // A grant here can't be lower than one from above, and My Folder itself has only its owner as Admin.
  const offered = (principal: Principal): Access[] => {
    const floor = loaded?.inherited.find((g) => principalKey(g.principal) === principalKey(principal))?.level ?? 'viewer';
    return levels.filter((level) => atLeast(level, floor) && !(loaded?.myFolder && level === 'admin'));
  };
  const change = (grants: Grant[]) => loaded && setLoaded({ ...loaded, grants });

  const save = async () => {
    if (!loaded) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await folderClient.setFolderGrants({
        folderId: folder.id,
        grants: loaded.grants.map((g) => ({ principal: principalToProto(g.principal), level: accessToProto(g.level) })),
      });
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={`Share ${folder.name}`} size="lg">
      {loaded === null ? (
        loadError ? (
          <Alert color="red">{loadError}</Alert>
        ) : (
          <Loader size="sm" aria-label="Loading who has access" />
        )
      ) : (
        <Stack>
          <AddGrant
            taken={new Set([
              ...loaded.grants.map((g) => principalKey(g.principal)),
              ...(loaded.owner ? [principalKey(loaded.owner)] : []),
            ])}
            offered={offered}
            onAdd={(grant) => change([...loaded.grants, grant])}
          />
          {loaded.owner && (
            <Text size="sm" c="dimmed">
              {loaded.myFolder
                ? `${loaded.owner.name} owns this My Folder, and is always its Admin.`
                : `${loaded.owner.name} owns the My Folder this is in, and is always its Admin.`}
            </Text>
          )}
          {loaded.grants.length === 0 ? (
            <Text size="sm" c="dimmed">
              Nobody is granted access to this folder itself.
            </Text>
          ) : (
            <Table aria-label="Access to this folder">
              <Table.Tbody>
                {loaded.grants.map((grant, i) => (
                  <Table.Tr key={principalKey(grant.principal)}>
                    <Table.Td>
                      <Who principal={grant.principal} level={grant.level} />
                    </Table.Td>
                    <Table.Td w={150}>
                      <Select
                        aria-label={`Access for ${grant.principal.name}`}
                        data={offered(grant.principal).map((level) => ({ value: level, label: accessName[level] }))}
                        value={grant.level}
                        allowDeselect={false}
                        onChange={(level) =>
                          level &&
                          change(loaded.grants.map((g, j) => (j === i ? { ...g, level: level as Access } : g)))
                        }
                      />
                    </Table.Td>
                    <Table.Td w={1}>
                      <Tooltip label="Remove">
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={`Remove ${grant.principal.name}`}
                          onClick={() => change(loaded.grants.filter((_, j) => j !== i))}
                        >
                          ×
                        </ActionIcon>
                      </Tooltip>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
          {loaded.inherited.length > 0 && (
            <Stack gap="xs">
              <Title order={5}>From folders above</Title>
              <Text size="xs" c="dimmed">
                These pass down to this folder, and can’t be lowered here.
              </Text>
              <Table aria-label="Access from folders above">
                <Table.Tbody>
                  {loaded.inherited.map((grant) => (
                    <Table.Tr key={principalKey(grant.principal)}>
                      <Table.Td>
                        <Who principal={grant.principal} level={grant.level} />
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm">{accessName[grant.level]}</Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm" c="dimmed">
                          From {grant.folderName}
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Stack>
          )}
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button loading={busy} onClick={() => void save()}>
              Save
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

/** A user or group's name, with their email, and a note if their role keeps them lower than the grant. */
function Who({ principal, level }: { principal: Principal; level: Access }) {
  const cap = roleCap(principal, level);
  return (
    <div>
      <Text size="sm">
        {principal.name}
        {principal.kind === 'group' && !principal.everyone && (
          <Text span size="xs" c="dimmed">
            {' '}
            (group)
          </Text>
        )}
      </Text>
      {principal.email && (
        <Text size="xs" c="dimmed">
          {principal.email}
        </Text>
      )}
      {cap && (
        <Text size="xs" c="orange">
          {cap}
        </Text>
      )}
    </div>
  );
}

interface AddGrantProps {
  /** Those already listed, who aren't offered again. */
  taken: Set<string>;
  offered: (principal: Principal) => Access[];
  onAdd: (grant: Grant) => void;
}

/** Searches for a user or group, and adds them at a level. */
function AddGrant({ taken, offered, onAdd }: AddGrantProps) {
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
  const levelsOffered = chosen ? offered(chosen) : ['viewer' as const];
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
          data={data.map((p) => ({ value: principalKey(p), label: p.email ? `${p.name} (${p.email})` : p.name }))}
          value={chosen ? principalKey(chosen) : null}
          onChange={(key) => setChosen(data.find((p) => principalKey(p) === key) ?? null)}
        />
        <Select
          aria-label="Access to add"
          w={130}
          data={levelsOffered.map((l) => ({ value: l, label: accessName[l] }))}
          value={levelShown}
          allowDeselect={false}
          onChange={(l) => l && setLevel(l as Access)}
        />
        <Button
          variant="default"
          disabled={!chosen}
          onClick={() => {
            if (chosen) {
              onAdd({ principal: chosen, level: levelShown });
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
