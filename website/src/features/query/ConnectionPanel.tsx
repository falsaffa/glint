import { Alert, Button, Group, Select, Stack } from '@mantine/core';
import { useState } from 'react';

import { schemaClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { useAppDispatch, useAppSelector } from '../../store';
import { fetchConnections, type Connection } from '../connections/connectionsSlice';
import { SyncStatus } from '../connections/SyncStatus';
import { SchemaBrowser } from './SchemaBrowser';

interface Props {
  /** Null for a saved chart whose connection was deleted. */
  connection: Connection | null;
  connections: Connection[];
  onConnectionChange: (id: string) => void;
}

/** The Connection tab: which database the SQL runs on, and what's in it. */
export function ConnectionPanel({ connection, connections, onConnectionChange }: Props) {
  const dispatch = useAppDispatch();
  const schema = useAppSelector((state) => state.schema);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const tables = connection && schema.connectionId === connection.id ? schema.tables : null;

  async function refresh(connectionId: string) {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await schemaClient.syncSchema({ connectionId });
    } catch (failure) {
      setRefreshError(errorMessage(failure));
    }
    // The new status shows the sync under way. The connections reload until it's done.
    await dispatch(fetchConnections());
    setRefreshing(false);
  }

  return (
    <Stack gap="sm" h="100%">
      <Select
        label="Database"
        data={connections.map((c) => ({ value: c.id, label: c.name }))}
        value={connection?.id ?? null}
        placeholder="Choose a database"
        error={!connection}
        allowDeselect={false}
        onChange={(id) => id && onConnectionChange(id)}
      />
      {connection && (
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <SyncStatus connection={connection} />
          <Button
            size="compact-sm"
            variant="default"
            loading={refreshing}
            disabled={connection.sync === 'syncing'}
            onClick={() => void refresh(connection.id)}
          >
            Refresh schema
          </Button>
        </Group>
      )}
      {refreshError && <Alert color="red">{refreshError}</Alert>}
      {schema.error && <Alert color="red">{schema.error}</Alert>}
      {tables && connection?.syncedAt !== null && <SchemaBrowser tables={tables} />}
    </Stack>
  );
}
