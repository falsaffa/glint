import { Button, Card, Group, Loader, Modal, Stack, Table, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { Link } from 'react-router';

import { chartClient, connectionClient, schemaClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch } from '../../store';
import { fetchConnections, type Connection } from './connectionsSlice';
import { QueryAccessDialog } from './QueryAccessDialog';
import { SyncStatus } from './SyncStatus';
import { useConnections } from './useConnections';

export function ConnectionsPage() {
  const dispatch = useAppDispatch();
  const { items, error } = useConnections();
  const [deleting, setDeleting] = useState<Connection | null>(null);
  const [sharing, setSharing] = useState<Connection | null>(null);
  // How many saved charts use the connection being deleted, once known.
  const [charts, setCharts] = useState<{ connectionId: string; count: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  function confirmDelete(connection: Connection) {
    setDeleting(connection);
    void chartClient.countCharts({ connectionId: connection.id }).then(
      ({ count }) => setCharts({ connectionId: connection.id, count: Number(count) }),
      // Without the count, the warning is only less specific.
      () => undefined,
    );
  }

  const chartCount = charts && deleting && charts.connectionId === deleting.id ? charts.count : null;

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (failure) {
      setActionError(errorMessage(failure));
    }
    await dispatch(fetchConnections());
    setBusy(false);
  }

  return (
    <Stack maw={1000}>
      <Group justify="space-between">
        <Title order={2}>Connections</Title>
        {items !== null && items.length > 0 && (
          <Button component={Link} to="/settings/connections/new">
            Add connection
          </Button>
        )}
      </Group>
      {(actionError ?? error) && (
        <Callout kind="error" title="Something went wrong">
          {actionError ?? error}
        </Callout>
      )}
      {items === null && !error && <Loader aria-label="Loading connections" />}
      {items?.length === 0 && (
        <Card withBorder>
          <Stack align="flex-start">
            <Text>Connect a database to browse its schema and run SQL on it.</Text>
            <Button component={Link} to="/settings/connections/new">
              Add connection
            </Button>
          </Stack>
        </Card>
      )}
      {items !== null && items.length > 0 && (
        <Table.ScrollContainer minWidth={700}>
          <Table verticalSpacing="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Name</Table.Th>
                <Table.Th>Database</Table.Th>
                <Table.Th>Schema</Table.Th>
                <Table.Th aria-label="Actions" />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {items.map((connection) => (
                <Table.Tr key={connection.id}>
                  <Table.Td>{connection.name}</Table.Td>
                  <Table.Td>
                    <Text size="sm">{connection.bigquery ? connection.bigquery.project : connection.database}</Text>
                    <Text size="xs" c="dimmed">
                      {connection.bigquery
                        ? `BigQuery, as ${connection.bigquery.serviceAccount}`
                        : connection.mongodb
                          ? `MongoDB, as ${connection.username} on ${connection.mongodb.address}`
                          : `${connection.username} on ${connection.host}:${connection.port}`}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <SyncStatus connection={connection} />
                  </Table.Td>
                  <Table.Td>
                    <Group gap={4} justify="flex-end" wrap="nowrap">
                      <Button size="compact-sm" variant="light" component={Link} to={`/query/${connection.id}`}>
                        Query
                      </Button>
                      <Button
                        size="compact-sm"
                        variant="subtle"
                        disabled={busy || connection.sync === 'syncing'}
                        onClick={() => void act(() => schemaClient.syncSchema({ connectionId: connection.id }))}
                      >
                        Refresh schema
                      </Button>
                      <Button size="compact-sm" variant="subtle" onClick={() => setSharing(connection)}>
                        Who can query
                      </Button>
                      <Button size="compact-sm" variant="subtle" component={Link} to={`/settings/connections/${connection.id}`}>
                        Edit
                      </Button>
                      <Button size="compact-sm" variant="subtle" color="red" onClick={() => confirmDelete(connection)}>
                        Delete
                      </Button>
                    </Group>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      {sharing && <QueryAccessDialog connection={sharing} onClose={() => setSharing(null)} />}
      <Modal opened={deleting !== null} onClose={() => setDeleting(null)} title={`Delete ${deleting?.name ?? ''}?`}>
        <Stack>
          <Text size="sm">
            Glint will forget this connection and its schema. The database itself isn&apos;t changed.
          </Text>
          {chartCount !== null && chartCount > 0 && (
            <Callout kind="warning">
              {chartCount === 1 ? '1 saved chart uses' : `${chartCount} saved charts use`} this connection, counting
              everyone&apos;s. {chartCount === 1 ? 'It keeps its' : 'They keep their'} SQL and settings, and will ask for
              another database.
            </Callout>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              color="red"
              onClick={() => {
                const id = deleting!.id;
                setDeleting(null);
                void act(() => connectionClient.deleteConnection({ id }));
              }}
            >
              Delete connection
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
