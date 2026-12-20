import { Badge, Group, Loader, Text } from '@mantine/core';

import type { Connection } from './connectionsSlice';

export function SyncStatus({ connection }: { connection: Connection }) {
  const { sync, syncError, syncedAt } = connection;
  if (sync === 'syncing') {
    return (
      <Group gap="xs">
        <Loader size="xs" />
        <Text size="sm">Syncing schema</Text>
      </Group>
    );
  }
  return (
    <div>
      <Badge color={sync === 'succeeded' ? 'green' : 'red'} variant="light">
        {sync === 'succeeded' ? 'Synced' : 'Sync failed'}
      </Badge>
      {sync === 'failed' && <Text size="sm">{syncError}</Text>}
      {syncedAt !== null && (
        <Text size="xs" c="dimmed">
          Last synced {new Date(syncedAt).toLocaleString()}
        </Text>
      )}
    </div>
  );
}
