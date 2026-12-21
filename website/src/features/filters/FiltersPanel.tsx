import {
  Alert,
  Badge,
  Box,
  Button,
  CloseButton,
  Code,
  Group,
  Loader,
  Popover,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useState } from 'react';
import { shallowEqual } from 'react-redux';

import { useAppDispatch, useAppSelector } from '../../store';
import {
  filterCreated,
  filterRemoved,
  filterRenamed,
  filterTargetAssigned,
  type ChartFilter,
  type FoundTarget,
} from '../query/querySlice';
import { missingTargets } from './request';
import { columnLabel } from './time';
import { describeChoice, kindNames, type Kind } from './value';

export type Highlight = { from: number; to: number }[] | null;

/**
 * Lists the conditions found in the SQL, and makes them into the chart's
 * filters. Pointing at one highlights it in the SQL.
 */
export function FiltersButton({ onHighlight }: { onHighlight: (ranges: Highlight) => void }) {
  const [opened, setOpened] = useState(false);
  const count = useAppSelector((state) => state.query.filters.list.length);
  const open = (next: boolean) => {
    setOpened(next);
    // The rows unmount under the pointer, so they can't clear it themselves.
    if (!next) {
      onHighlight(null);
    }
  };
  return (
    <Popover
      opened={opened}
      onChange={open}
      // Below, over the results, so the highlighted SQL stays in view.
      position="bottom-end"
      // No taller than the room below, with the rest scrolling.
      middlewares={{ flip: false, shift: true, size: { padding: 16 } }}
      shadow="md"
      width={460}
    >
      <Popover.Target>
        <Button
          variant="default"
          onClick={() => open(!opened)}
          rightSection={
            count > 0 && (
              <Badge size="sm" circle aria-hidden>
                {count}
              </Badge>
            )
          }
          aria-label={count > 0 ? `Filters (${count})` : 'Filters'}
        >
          Filters
        </Button>
      </Popover.Target>
      <Popover.Dropdown p={0}>
        <Box p="md" mah="inherit" style={{ overflowY: 'auto' }}>
          <Panel onHighlight={onHighlight} />
        </Box>
      </Popover.Dropdown>
    </Popover>
  );
}

function Panel({ onHighlight }: { onHighlight: (ranges: Highlight) => void }) {
  const { list, found, finding } = useAppSelector((state) => state.query.filters);
  const sql = useAppSelector((state) => state.query.sql);
  const current = found?.sql === sql ? found : null;

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Text fw={600}>Filters</Text>
        {finding && (
          <Group gap={6}>
            <Loader size={12} aria-hidden />
            <Text size="xs" c="dimmed">
              Looking for conditions…
            </Text>
          </Group>
        )}
      </Group>

      {list.length > 0 && (
        <Stack gap="xs">
          <Text size="sm" c="dimmed">
            Anyone viewing the chart can change these, without changing the chart.
          </Text>
          {list.map((filter) => (
            <FilterCard key={filter.id} filter={filter} />
          ))}
        </Stack>
      )}

      <Stack gap="xs">
        <Text size="sm" fw={500}>
          Conditions in the SQL
        </Text>
        {current?.unreadable && (
          <Alert color="yellow" p="xs">
            <Text size="sm">{current.unreadable}</Text>
          </Alert>
        )}
        {current && !current.unreadable && current.targets.length === 0 && (
          <Text size="sm" c="dimmed">
            Glint didn’t find any. Filters come from conditions such as{' '}
            <Code>created_at &gt;= &apos;2026-01-01&apos;</Code> or <Code>status = &apos;paid&apos;</Code> in a WHERE.
          </Text>
        )}
        {!current && !finding && (
          <Text size="sm" c="dimmed">
            Write a query with a condition, such as <Code>created_at &gt;= &apos;2026-01-01&apos;</Code> or{' '}
            <Code>status = &apos;paid&apos;</Code>.
          </Text>
        )}
        {current?.targets.map((target) => (
          <TargetRow key={target.target} target={target} filters={list} onHighlight={onHighlight} />
        ))}
      </Stack>
    </Stack>
  );
}

function FilterCard({ filter }: { filter: ChartFilter }) {
  const dispatch = useAppDispatch();
  const missing = useAppSelector((state) => missingTargets(state, filter.targets), shallowEqual);
  const name = filter.name.trim() || 'Untitled filter';
  return (
    <Box p="xs" bd="1px solid var(--mantine-color-default-border)" style={{ borderRadius: 'var(--mantine-radius-sm)' }}>
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <KindBadge kind={filter.kind} mb={6} />
        <TextInput
          size="xs"
          flex={1}
          label="Name"
          value={filter.name}
          placeholder="Untitled filter"
          onChange={(e) => dispatch(filterRenamed({ id: filter.id, name: e.currentTarget.value }))}
        />
        <CloseButton
          aria-label={`Remove the filter ${name}`}
          onClick={() => dispatch(filterRemoved(filter.id))}
          mb={4}
        />
      </Group>
      {missing.length > 0 && (
        <Group gap="xs" mt="xs" wrap="nowrap">
          <Text size="xs" c="red" flex={1}>
            {missing.length === filter.targets.length
              ? 'Not found in the SQL. Put its conditions back, or remove it.'
              : `${missing.length} of its conditions aren’t in the SQL any more.`}
          </Text>
          {missing.length < filter.targets.length && (
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => missing.forEach((t) => dispatch(filterTargetAssigned(t, null)))}
            >
              Forget them
            </Button>
          )}
        </Group>
      )}
    </Box>
  );
}

function TargetRow({
  target,
  filters,
  onHighlight,
}: {
  target: FoundTarget;
  filters: ChartFilter[];
  onHighlight: (ranges: Highlight) => void;
}) {
  const dispatch = useAppDispatch();
  const owner = filters.find((f) => f.targets.includes(target.target));
  return (
    <Group
      gap="xs"
      wrap="nowrap"
      align="center"
      onMouseEnter={() => onHighlight(target.ranges)}
      onMouseLeave={() => onHighlight(null)}
      onFocus={() => onHighlight(target.ranges)}
      onBlur={() => onHighlight(null)}
    >
      <Stack gap={0} flex={1} miw={0}>
        <Group gap={6} wrap="nowrap">
          <KindBadge kind={target.kind} />
          <Text size="xs" c="dimmed" truncate="end">
            {target.place}
          </Text>
        </Group>
        <Text size="sm" truncate="end">
          <Code>{target.column}</Code> {target.written ? describeChoice(target.written) : ''}
        </Text>
        {!target.written && (
          <Text size="xs" ff="monospace" c="dimmed" truncate="end">
            {target.writtenSql}
          </Text>
        )}
      </Stack>
      <Select
        size="xs"
        w={150}
        aria-label={`Filter for ${target.column} in the ${target.place}`}
        data={[
          { value: 'none', label: 'Not a filter' },
          { value: 'new', label: 'New filter' },
          // A filter's conditions are all of one kind.
          ...filters
            .filter((f) => f.kind === target.kind)
            .map((f) => ({ value: f.id, label: f.name.trim() || 'Untitled filter' })),
        ]}
        value={owner?.id ?? 'none'}
        allowDeselect={false}
        comboboxProps={{ withinPortal: false }}
        onChange={(choice) => {
          if (choice === 'none') {
            dispatch(filterTargetAssigned(target.target, null));
          } else if (choice === 'new') {
            dispatch(filterCreated(target.target, columnLabel(target.columnName), target.kind));
          } else if (choice) {
            dispatch(filterTargetAssigned(target.target, choice));
          }
        }}
      />
    </Group>
  );
}

/** Says what a filter or condition holds: Date, Text, Number, or True/false. */
function KindBadge({ kind, mb }: { kind: Kind; mb?: number }) {
  return (
    <Badge size="xs" variant="light" color="gray" radius="sm" mb={mb} style={{ flexShrink: 0 }}>
      {kindNames[kind]}
    </Badge>
  );
}
