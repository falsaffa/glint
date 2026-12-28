import { AccordionChevron, Button, Group, Popover, Text } from '@mantine/core';
import { useCallback, useState } from 'react';
import { shallowEqual } from 'react-redux';

import { useAppDispatch, useAppSelector } from '../../store';
import { filterValueChanged, type ChartFilter, type FoundTarget } from '../query/querySlice';
import { hasChanges } from '../query/changes';
import { useLanguage } from '../query/languages';
import { ClearHalf } from './ClearHalf';
import { foundTextOptions, savedTextOptions } from './options';
import { missingTargets } from './request';
import { commonGrains, describeChoice, type FilterChoice } from './value';
import { ListOpenContext, useListOpen, ValuePicker, type TextOptions } from './ValuePicker';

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
  const value = useAppSelector((state) => state.query.filters.values[filter.id] ?? null);
  const missing = useAppSelector((state) => missingTargets(state, filter.targets).length > 0);
  const targets = useAppSelector(
    (state) => state.query.filters.found?.targets.filter((t) => filter.targets.includes(t.target)) ?? [],
    shallowEqual,
  );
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
  return (
    <FilterButton
      filter={filter}
      value={value}
      missing={missing}
      targets={targets}
      loadOptions={loadOptions}
      onChange={(next) => {
        dispatch(filterValueChanged({ id: filter.id, value: next }));
        onChange();
      }}
    />
  );
}

interface FilterButtonProps {
  filter: ChartFilter;
  /** What replaces what the SQL says for now, if anything does. */
  value: FilterChoice | null;
  /** Whether its conditions aren't in the SQL any more. */
  missing: boolean;
  /** Its conditions as found in the SQL, once they are. */
  targets: FoundTarget[];
  loadOptions: () => Promise<TextOptions>;
  onChange: (value: FilterChoice | null) => void;
}

/** One filter: its name and value, which open a picker for another. */
export function FilterButton({ filter, value, missing, targets, loadOptions, onChange }: FilterButtonProps) {
  const [opened, setOpened] = useState(false);
  const { closeOnEscape, onListOpen } = useListOpen();
  const target = targets[0];
  const name = filter.name.trim() || 'Untitled filter';
  const { word } = useLanguage();

  // What the SQL says, or what replaces it for now.
  const text = value
    ? describeChoice(value)
    : missing
      ? `Not found in the ${word}`
      : target?.written
        ? describeChoice(target.written)
        : (target?.writtenSql ?? 'As written');

  const own = filter.kind === 'date' ? 'period' : filter.kind === 'grain' ? 'time grain' : 'value';

  function choose(next: FilterChoice | null) {
    setOpened(false);
    onChange(next);
  }

  return (
    <Button.Group>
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
            c={missing ? 'red' : undefined}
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
              grains={commonGrains(targets)}
              onChange={choose}
            />
          </ListOpenContext.Provider>
        </Popover.Dropdown>
      </Popover>
      {value && (
        <ClearHalf
          tooltip={`Use the chart’s own ${own}`}
          label={`Use the chart’s own ${own} for ${name}`}
          onClear={() => choose(null)}
        />
      )}
    </Button.Group>
  );
}
