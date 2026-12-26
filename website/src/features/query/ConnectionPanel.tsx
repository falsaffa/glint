import { ActionIcon, Group, Input, Select, Space, Stack, Tooltip } from '@mantine/core';
import { useId } from 'react';

import { Callout } from '../../components/Callout';
import { InfoIcon } from '../../components/icons';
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
  const queriesRecorded = useAppSelector((state) => state.connections.queriesRecorded);
  const id = useId();
  const tables = connection && schema.connectionId === connection.id ? schema.tables : null;

  return (
    <Stack gap="sm" h="100%">
      <div>
        <Group gap={2}>
          <Input.Label id={`${id}-label`} htmlFor={id}>
            Database
          </Input.Label>
          {queriesRecorded && <RecordedNotice />}
        </Group>
        <Select
          id={id}
          data={connections.map((c) => ({ value: c.id, label: c.name }))}
          value={connection?.id ?? null}
          placeholder="Choose a database"
          error={!connection}
          allowDeselect={false}
          onChange={(id) => id && onConnectionChange(id)}
        />
      </div>
      {/* Room between the database and what's in it. */}
      <Space />
      {schema.error && <Callout kind="error">{schema.error}</Callout>}
      {tables && connection?.syncedAt !== null && <SchemaBrowser tables={tables} />}
    </Stack>
  );
}

/** Tells people, quietly, that their queries are in the audit log. */
function RecordedNotice() {
  const text = 'Admins can see the queries you run';
  return (
    <Tooltip label={text} events={{ hover: true, focus: true, touch: true }}>
      <ActionIcon variant="transparent" color="gray" size="xs" aria-label={text}>
        <InfoIcon size={14} color="var(--mantine-color-dimmed)" />
      </ActionIcon>
    </Tooltip>
  );
}
