import { AccordionChevron, Button, CloseButton, Group, Popover, Text, Tooltip } from '@mantine/core';
import { useState } from 'react';

import { useAppDispatch, useAppSelector } from '../../store';
import { filterValueChanged, type ChartFilter } from '../query/querySlice';
import { missingTargets } from './request';
import { describeTime, type TimeValue } from './time';
import { TimePicker } from './TimePicker';

/** The chart's filters, above its results. Changing one runs the chart again. */
export function FilterBar({ onChange }: { onChange: () => void }) {
  const list = useAppSelector((state) => state.query.filters.list);
  if (list.length === 0) {
    return null;
  }
  return (
    <Group gap="xs" role="group" aria-label="Chart filters">
      {list.map((filter) => (
        <FilterChip key={filter.id} filter={filter} onChange={onChange} />
      ))}
    </Group>
  );
}

function FilterChip({ filter, onChange }: { filter: ChartFilter; onChange: () => void }) {
  const dispatch = useAppDispatch();
  const [opened, setOpened] = useState(false);
  const value = useAppSelector((state) => state.query.filters.values[filter.id] ?? null);
  const missing = useAppSelector((state) => missingTargets(state, filter.targets).length > 0);
  const target = useAppSelector((state) =>
    state.query.filters.found?.targets.find((t) => filter.targets.includes(t.target)),
  );
  const name = filter.name.trim() || 'Untitled filter';

  // What the SQL says, or what replaces it for now.
  const text = value
    ? describeTime(value)
    : missing
      ? 'Not found in the SQL'
      : target?.written
        ? describeTime(target.written)
        : (target?.writtenSql ?? 'As written');

  function choose(next: TimeValue | null) {
    dispatch(filterValueChanged({ id: filter.id, value: next }));
    setOpened(false);
    onChange();
  }

  return (
    <Group gap={0} wrap="nowrap">
      <Popover opened={opened} onChange={setOpened} position="bottom-start" shadow="md" trapFocus>
        <Popover.Target>
          <Button
            size="xs"
            variant={value ? 'light' : 'default'}
            color={missing ? 'red' : undefined}
            rightSection={<AccordionChevron size={12} />}
            onClick={() => setOpened((o) => !o)}
            aria-label={`${name}: ${text}`}
            maw={360}
          >
            <Text span size="xs" fw={600} mr={4}>
              {name}:
            </Text>
            <Text span size="xs" truncate="end" ff={!value && !target?.written && !missing ? 'monospace' : undefined}>
              {text}
            </Text>
          </Button>
        </Popover.Target>
        <Popover.Dropdown>
          <TimePicker value={value ?? target?.written ?? null} onChange={choose} />
        </Popover.Dropdown>
      </Popover>
      {value && (
        <Tooltip label="Use the chart’s own period">
          <CloseButton size="sm" aria-label={`Use the chart’s own period for ${name}`} onClick={() => choose(null)} />
        </Tooltip>
      )}
    </Group>
  );
}
