import { Badge, Button, Group, Modal, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { timestampDate, type Timestamp } from '@bufbuild/protobuf/wkt';
import { useCallback, useEffect, useState } from 'react';

import { appClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { ConnectedApp } from '../../gen/glint/v1/app_pb';

function formatDate(t: Timestamp | undefined) {
  return t ? timestampDate(t).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
}

/** Where the app is. Those on someone's own computer have no address. */
function placeOf({ clientId }: ConnectedApp) {
  return URL.canParse(clientId) ? new URL(clientId).host : 'On a computer';
}

/** What an app may do, in a few words. */
function may({ canChange, canRemember, canReview }: ConnectedApp) {
  const list = [
    'Read',
    ...(canChange ? ['make changes'] : []),
    ...(canRemember ? ['remember'] : []),
    ...(canReview ? ['review context'] : []),
  ];
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(list);
}

/** What it wasn't allowed, which people may not know they left out. */
const cannot = ({ canChange, canRemember }: ConnectedApp) => [
  ...(canRemember ? [] : ['Can’t remember']),
  ...(canChange ? [] : ['Can’t make changes']),
];

interface Props {
  /** Among the steps to connect one, rather than on the Account page. With none, it then shows nothing. */
  inDialog?: boolean;
}

/** The AI apps that can use Glint as the user, each with what it may do, to disconnect them. */
export function ConnectedApps({ inDialog = false }: Props) {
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

  if (inDialog && apps !== null && apps.length === 0 && !problem) {
    return null;
  }
  const shortOfSome = apps?.some((app) => cannot(app).length > 0);
  return (
    <>
      <Title order={2} size="h4" mt={inDialog ? 'xs' : 'md'}>
        Connected apps{' '}
        {apps !== null && apps.length > 0 && (
          <Text span inherit c="dimmed">
            {apps.length}
          </Text>
        )}
      </Title>
      {problem && (
        <Callout kind="error" title="Nothing changed" withCloseButton onClose={() => setProblem(null)}>
          {problem}
        </Callout>
      )}
      {apps !== null && apps.length === 0 && (
        <Text size="sm" c="dimmed">
          No AI apps yet. Connect one from the account menu.
        </Text>
      )}
      {apps !== null && apps.length > 0 && (
        <Table verticalSpacing="sm" aria-label="Connected apps">
          <Table.Tbody>
            {apps.map((app) => (
              <Table.Tr key={app.id}>
                <Table.Td>
                  <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                    {app.name}{' '}
                    <Text span inherit fw={400} c="dimmed">
                      {placeOf(app)}
                    </Text>
                  </Text>
                  <Group gap={6} my={4}>
                    <Text size="sm">{may(app)}</Text>
                    {cannot(app).map((what) => (
                      <Badge key={what} color="gray" variant="light" size="sm" tt="none">
                        {what}
                      </Badge>
                    ))}
                  </Group>
                  <Text size="xs" c="dimmed">
                    Connected {formatDate(app.connectedAt)} · {app.lastUsedAt ? `Last used ${formatDate(app.lastUsedAt)}` : 'Never used'}
                  </Text>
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
      {shortOfSome && (
        <Text size="sm" c="dimmed">
          An app gets a permission only when it connects. To give one more, disconnect it, then connect it again{' '}
          {inDialog ? 'with the steps below' : 'with the steps under Connect AI apps in the account menu'}.
        </Text>
      )}
      <Modal
        opened={disconnecting !== null}
        onClose={() => setDisconnecting(null)}
        title={`Disconnect ${disconnecting?.name}?`}
        stackId="disconnect"
      >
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
