import { AccordionChevron, Button, CloseButton, Group, Popover, Text, Tooltip } from '@mantine/core';
import { useCallback, useState } from 'react';
import { shallowEqual } from 'react-redux';

import { useAppDispatch, useAppSelector } from '../../store';
import { filterValueChanged, type ChartFilter } from '../query/querySlice';
import { hasChanges } from '../query/changes';
import { foundTextOptions, savedTextOptions } from './options';
import { missingTargets } from './request';
import { describeChoice, type FilterChoice } from './value';
import { ListOpenContext, useListOpen, ValuePicker } from './ValuePicker';

/** The chart's filters, above its results. Changing one runs the chart again. */
export function FilterBar({ onChange }: { onChange: () => void }) {
  const list = useAppSelector((state) => state.query.filters.list);
  if (list.length === 0) {
    return null;
  }
  return (
    <Group gap="xs" justify="flex-end" role="group" aria-label="Chart filters">
      {list.map((filter) => (
        <FilterChip key={filter.id} filter={filter} onChange={onChange} />
      ))}
    </Group>
  );
}

function FilterChip({ filter, onChange }: { filter: ChartFilter; onChange: () => void }) {
  const dispatch = useAppDispatch();
  const [opened, setOpened] = useState(false);
  const { closeOnEscape, onListOpen } = useListOpen();
  const value = useAppSelector((state) => state.query.filters.values[filter.id] ?? null);
  const missing = useAppSelector((state) => missingTargets(state, filter.targets).length > 0);
  const targets = useAppSelector(
    (state) => state.query.filters.found?.targets.filter((t) => filter.targets.includes(t.target)) ?? [],
    shallowEqual,
  );
  const target = targets[0];
  // The database the conditions were found for.
  const connectionId = useAppSelector((state) => state.query.filters.found?.connectionId ?? null);
  const sql = useAppSelector((state) => state.query.filters.found?.sql ?? '');
  // A saved chart, as saved, reads its values through the chart, which needs only access to it.
  const savedId = useAppSelector((state) => (state.query.saved && !hasChanges(state) ? state.query.saved.id : null));
  const loadOptions = useCallback(
    () =>
      savedId ? savedTextOptions(savedId, filter.targets, targets) : foundTextOptions(connectionId, sql, targets),
    [savedId, filter.targets, connectionId, sql, targets],
  );
  const name = filter.name.trim() || 'Untitled filter';

  // What the SQL says, or what replaces it for now.
  const text = value
    ? describeChoice(value)
    : missing
      ? 'Not found in the SQL'
      : target?.written
        ? describeChoice(target.written)
        : (target?.writtenSql ?? 'As written');

  const own = filter.kind === 'date' ? 'period' : 'value';

  function choose(next: FilterChoice | null) {
    dispatch(filterValueChanged({ id: filter.id, value: next }));
    setOpened(false);
    onChange();
  }

  return (
    <Group gap={0} wrap="nowrap">
      <Popover
        opened={opened}
        onChange={setOpened}
        position="bottom-start"
        shadow="md"
        trapFocus
        closeOnEscape={closeOnEscape}
      >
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
          <ListOpenContext.Provider value={onListOpen}>
            <ValuePicker
              kind={filter.kind}
              value={value ?? target?.written ?? null}
              loadOptions={filter.kind === 'text' ? loadOptions : undefined}
              onChange={choose}
            />
          </ListOpenContext.Provider>
        </Popover.Dropdown>
      </Popover>
      {value && (
        <Tooltip label={`Use the chart’s own ${own}`}>
          <CloseButton size="sm" aria-label={`Use the chart’s own ${own} for ${name}`} onClick={() => choose(null)} />
        </Tooltip>
      )}
    </Group>
  );
}
