import { Badge, Box, Group, NavLink, ScrollArea, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';

import type { SchemaTable } from './schemaSlice';

/** More than this is too slow to draw, and too long to scroll through. */
const maxShown = 200;

export function SchemaBrowser({ tables }: { tables: SchemaTable[] }) {
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const wanted = filter.trim().toLowerCase();
  const matches = tables.filter(
    (table) =>
      `${table.schema}.${table.name}`.toLowerCase().includes(wanted) ||
      table.columns.some((column) => column.name.toLowerCase().includes(wanted)),
  );

  function toggle(id: string, opened: boolean) {
    const next = new Set(open);
    if (opened) {
      next.add(id);
    } else {
      next.delete(id);
    }
    setOpen(next);
  }

  return (
    <Stack gap="xs" flex={1} mih={0}>
      <TextInput
        aria-label="Find a table or column"
        placeholder="Find a table or column"
        value={filter}
        onChange={(event) => setFilter(event.currentTarget.value)}
      />
      {/* Fills what's left of the pane. Its scrollbar shows only while scrolling, as the chart editor's does. */}
      <ScrollArea flex={1} mih={0} type="scroll" offsetScrollbars="y">
        {matches.length === 0 && (
          <Text size="sm" c="dimmed">
            {tables.length === 0 ? 'This user can’t read any tables in this database.' : 'Nothing matches.'}
          </Text>
        )}
        {matches.slice(0, maxShown).map((table) => (
          <NavLink
            key={table.id}
            component="button"
            label={table.schema === 'public' ? table.name : `${table.schema}.${table.name}`}
            title={table.comment || undefined}
            rightSection={
              table.kind === 'view' ? (
                <Badge size="xs" variant="light" color="gray">
                  View
                </Badge>
              ) : undefined
            }
            opened={open.has(table.id)}
            onChange={(opened) => toggle(table.id, opened)}
            childrenOffset="sm"
          >
            {open.has(table.id) ? <Columns table={table} /> : <></>}
          </NavLink>
        ))}
        {matches.length > maxShown && (
          <Text size="xs" c="dimmed" p="xs">
            Showing {maxShown} of {matches.length}. Type above to narrow them down.
          </Text>
        )}
      </ScrollArea>
    </Stack>
  );
}

function Columns({ table }: { table: SchemaTable }) {
  return (
    <Box pb="xs">
      {table.columns.map((column) => (
        <Box key={column.name} py={2} title={column.comment || undefined}>
          <Group gap="xs" justify="space-between" wrap="nowrap">
            <Text size="sm" truncate>
              {column.name}
            </Text>
            <Text size="xs" c="dimmed" truncate>
              {column.primaryKey && 'key · '}
              {column.type}
            </Text>
          </Group>
          {column.references && (
            <Text size="xs" c="dimmed" truncate>
              → {column.references}
            </Text>
          )}
        </Box>
      ))}
    </Box>
  );
}
