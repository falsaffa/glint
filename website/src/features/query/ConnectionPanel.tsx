import { Alert, Select, Space, Stack } from '@mantine/core';

import { useAppSelector } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import { SchemaBrowser } from './SchemaBrowser';

interface Props {
  /** Null for a saved chart whose connection was deleted. */
  connection: Connection | null;
  connections: Connection[];
  onConnectionChange: (id: string) => void;
}

/** The Connection tab: which database the SQL runs on, and what's in it. */
export function ConnectionPanel({ connection, connections, onConnectionChange }: Props) {
  const schema = useAppSelector((state) => state.schema);
  const tables = connection && schema.connectionId === connection.id ? schema.tables : null;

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
      {/* Room between the database and what's in it. */}
      <Space />
      {schema.error && <Alert color="red">{schema.error}</Alert>}
      {tables && connection?.syncedAt !== null && <SchemaBrowser tables={tables} />}
    </Stack>
  );
}
