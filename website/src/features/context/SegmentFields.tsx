import { Button, Card, Group, Select, Stack, Text, Textarea } from '@mantine/core';

import type { Connection } from '../connections/connectionsSlice';
import { CountRows } from './CountRows';
import { newKey, nextConnection, withConnection, type EntryDraft, type SegmentDraft } from './draft';
import { useTableNames } from './useTableNames';

interface Props {
  draft: EntryDraft;
  onChange: (draft: EntryDraft) => void;
  connections: Connection[];
}

/** A segment's conditions: one for each connection that has the rows. */
export function SegmentFields({ draft, onChange, connections }: Props) {
  const { segments } = draft;
  const names = useTableNames(segments.map((s) => s.connectionId));
  const taken = segments.map((s) => s.connectionId);

  const add = () => {
    const connectionId = nextConnection(draft, taken, connections.map((c) => c.id));
    onChange(
      withConnection({ ...draft, segments: [...segments, { key: newKey(), connectionId, table: '', condition: '' }] }, connectionId),
    );
  };
  const change = (key: number, change: Partial<SegmentDraft>) => {
    const next = { ...draft, segments: segments.map((s) => (s.key === key ? { ...s, ...change } : s)) };
    onChange(change.connectionId ? withConnection(next, change.connectionId) : next);
  };

  return (
    <Stack gap="sm">
      <div>
        <Text size="sm" fw={500}>
          Conditions
        </Text>
        <Text size="xs" c="dimmed">
          Which rows count. Databases keep the same thing in different ways, so each connection has its own.
        </Text>
      </div>
      {segments.map((segment) => {
        const loaded = names[segment.connectionId];
        const tables = loaded && 'tables' in loaded ? loaded.tables : [];
        return (
          <Card key={segment.key} withBorder component="fieldset" aria-label="Condition" m={0}>
            <Stack gap="sm">
              <Group align="flex-start" grow>
                <Select
                  label="Connection"
                  data={connections
                    .filter(({ id }) => id === segment.connectionId || !taken.includes(id))
                    .map(({ id, name }) => ({ value: id, label: name }))}
                  value={segment.connectionId || null}
                  onChange={(id) => id && change(segment.key, { connectionId: id, table: '' })}
                  allowDeselect={false}
                />
                <Select
                  label="Table"
                  placeholder={segment.connectionId && !loaded ? 'Loading…' : 'Choose a table'}
                  // One that's gone stays, to show what it was.
                  data={segment.table && !tables.includes(segment.table) ? [segment.table, ...tables] : tables}
                  value={segment.table || null}
                  onChange={(table) => change(segment.key, { table: table ?? '' })}
                  error={loaded && 'failure' in loaded ? loaded.failure : undefined}
                  searchable
                  limit={100}
                  nothingFoundMessage="No table has this name"
                  allowDeselect={false}
                />
              </Group>
              <Textarea
                label="Condition"
                description="What goes after WHERE"
                placeholder="canceled_at IS NULL AND plan <> 'trial'"
                value={segment.condition}
                onChange={(event) => change(segment.key, { condition: event.currentTarget.value })}
                styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
                spellCheck={false}
                autosize
                minRows={2}
              />
              <Group justify="space-between" align="flex-start" wrap="nowrap">
                <CountRows connectionId={segment.connectionId} table={segment.table} condition={segment.condition} />
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  onClick={() => onChange({ ...draft, segments: segments.filter((s) => s.key !== segment.key) })}
                >
                  Remove
                </Button>
              </Group>
            </Stack>
          </Card>
        );
      })}
      {(segments.length === 0 || segments.length < connections.length) && (
        <Button variant="default" size="xs" onClick={add} style={{ alignSelf: 'flex-start' }}>
          {segments.length === 0 ? 'Add a condition' : 'Add another connection'}
        </Button>
      )}
    </Stack>
  );
}
