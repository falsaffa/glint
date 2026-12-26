import { ActionIcon, Button, Group, Loader, Modal, Stack, Table, Text, Tooltip } from '@mantine/core';
import { useEffect, useState } from 'react';

import { connectionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { AddPrincipal } from '../folders/AddPrincipal';
import { principalFromProto, principalKey, principalToProto, type Principal } from '../folders/sharing';

interface Props {
  connection: { id: string; name: string };
  onClose: () => void;
}

/** Who can query a connection: choose it, see its schema, and write SQL on it. For admins. */
export function QueryAccessDialog({ connection, onClose }: Props) {
  const [list, setList] = useState<Principal[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    connectionClient.getConnectionGrants({ connectionId: connection.id }).then(
      (res) => setList(res.principals.map(principalFromProto)),
      (failure: unknown) => setLoadError(errorMessage(failure)),
    );
  }, [connection.id]);

  const save = async () => {
    if (!list) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectionClient.setConnectionGrants({ connectionId: connection.id, principals: list.map(principalToProto) });
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={`Who can query ${connection.name}`} size="lg">
      {list === null ? (
        loadError ? (
          <Callout kind="error">{loadError}</Callout>
        ) : (
          <Loader size="sm" aria-label="Loading who can query" />
        )
      ) : (
        <Stack>
          <Text size="sm" c="dimmed">
            They can choose this database, see its schema, and write SQL on it. Admins always can. Anyone can view
            the charts and dashboards shared with them without it.
          </Text>
          <AddPrincipal taken={new Set(list.map(principalKey))} onAdd={(principal) => setList([...list, principal])} />
          {list.length === 0 ? (
            <Text size="sm" c="dimmed">
              Only admins can query this database.
            </Text>
          ) : (
            <Table aria-label="Who can query">
              <Table.Tbody>
                {list.map((principal) => (
                  <Table.Tr key={principalKey(principal)}>
                    <Table.Td>
                      <Text size="sm">{principal.name}</Text>
                      {principal.email && (
                        <Text size="xs" c="dimmed">
                          {principal.email}
                        </Text>
                      )}
                      {principal.role === 'viewer' && (
                        <Text size="xs" c="orange">
                          Viewer role: can’t write queries
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td w={1}>
                      <Tooltip label="Remove">
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          aria-label={`Remove ${principal.name}`}
                          onClick={() => setList(list.filter((p) => principalKey(p) !== principalKey(principal)))}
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
          {error && <Callout kind="error">{error}</Callout>}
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
