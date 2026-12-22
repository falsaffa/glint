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
import { useEffect, useState } from 'react';

import { contentClient, folderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { AddPrincipal } from './AddPrincipal';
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
  /** Reach the folder through Settings › Content, as an admin, whatever access they have to it. */
  asAdmin?: boolean;
}

/** Shows who has access to a folder, and lets its Admins change that. */
export function ShareDialog({ folder, onClose, asAdmin = false }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const get = asAdmin ? contentClient.getContentGrants : folderClient.getFolderGrants;
    get({ folderId: folder.id }).then(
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
  }, [folder.id, asAdmin]);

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
      const request = {
        folderId: folder.id,
        grants: loaded.grants.map((g) => ({ principal: principalToProto(g.principal), level: accessToProto(g.level) })),
      };
      await (asAdmin ? contentClient.setContentGrants(request) : folderClient.setFolderGrants(request));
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
          {asAdmin && (
            <Alert color="gray">
              You’re changing this as an admin. To work on the folder yourself, give yourself access here.
            </Alert>
          )}
          <AddPrincipal
            taken={new Set([
              ...loaded.grants.map((g) => principalKey(g.principal)),
              ...(loaded.owner ? [principalKey(loaded.owner)] : []),
            ])}
            offered={offered}
            onAdd={(principal, level) => change([...loaded.grants, { principal, level }])}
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
