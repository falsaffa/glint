import { Alert, Button, Group, Modal, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import { useCallback, useEffect, useState } from 'react';

import { appClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { ConnectedApp } from '../../gen/glint/v1/app_pb';

function formatDate(t: Timestamp | undefined) {
  return t ? timestampDate(t).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never';
}

/** What an app may do, in a few words. */
function may({ canChange, canRemember }: ConnectedApp) {
  if (canChange && canRemember) {
    return 'Read, make changes, and remember';
  }
  return canChange ? 'Read and make changes' : canRemember ? 'Read and remember' : 'Read';
}

/** The AI apps someone allowed to act as them, on their Account page. */
export function ConnectedApps() {
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState<ConnectedApp | null>(null);

  const load = useCallback(
    () =>
      appClient.listConnectedApps({}).then(
        (res) => setApps(res.apps),
        (failure: unknown) => setProblem(errorMessage(failure)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function disconnect(app: ConnectedApp) {
    setDisconnecting(null);
    setProblem(null);
    try {
      await appClient.disconnectApp({ id: app.id });
      notifications.show({ message: `${app.name} is disconnected` });
    } catch (failure) {
      setProblem(errorMessage(failure));
    }
    await load();
  }

  return (
    <>
      <Title order={2} size="h4" mt="md">
        Connected apps
      </Title>
      {problem && (
        <Alert color="red" title="Nothing changed" withCloseButton onClose={() => setProblem(null)}>
          {problem}
        </Alert>
      )}
      {apps !== null && apps.length === 0 && (
        <Text size="sm" c="dimmed">
          No AI apps yet. Connect one from the account menu.
        </Text>
      )}
      {apps !== null && apps.length > 0 && (
        <Table verticalSpacing="sm" aria-label="Connected apps">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>App</Table.Th>
              <Table.Th>May</Table.Th>
              <Table.Th>Connected</Table.Th>
              <Table.Th>Last used</Table.Th>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {apps.map((app) => (
              <Table.Tr key={app.id}>
                <Table.Td>
                  <Text size="sm">{app.name}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{may(app)}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{formatDate(app.connectedAt)}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{formatDate(app.lastUsedAt)}</Text>
                </Table.Td>
                <Table.Td>
                  <Group justify="flex-end">
                    <Button variant="default" size="xs" onClick={() => setDisconnecting(app)}>
                      Disconnect…
                    </Button>
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Modal opened={disconnecting !== null} onClose={() => setDisconnecting(null)} title={`Disconnect ${disconnecting?.name}?`}>
        <Stack>
          <Text size="sm">It stops working at once. To use it again, connect it again from the app.</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDisconnecting(null)}>
              Cancel
            </Button>
            <Button color="red" onClick={() => void disconnect(disconnecting!)}>
              Disconnect
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
