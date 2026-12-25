import { AccordionChevron, Button, Group, Popover, Text, Tooltip } from '@mantine/core';
import { useCallback, useState } from 'react';

import { ClearHalf } from '../filters/ClearHalf';
import { fixedDates, localToday } from '../filters/fixedDates';
import { describeTime } from '../filters/time';
import { describeChoice, type FilterChoice } from '../filters/value';
import { ListOpenContext, useListOpen, ValuePicker, type TextOptions } from '../filters/ValuePicker';
import type { ChartFilter } from '../query/querySlice';
import type { FixedValue } from './documentSlice';

interface Props {
  /** What the group is, for screen readers. */
  label: string;
  filters: ChartFilter[];
  values: FixedValue[];
  /** What a filter with no value here shows, such as what its SQL says. */
  unset: string;
  /** The values a text filter offers. */
  loadOptions: (filter: ChartFilter) => Promise<TextOptions>;
  onChange: (values: FixedValue[]) => void;
  /** Offers to fix a relative period to the days it covers today, as a document is usually about a fixed time. */
  offerFixed?: boolean;
}

/**
 * A chart's filters in a document, while editing: the values chosen here are
 * kept with the document. Reading, they show in words and can't change.
 */
export function ValueChips({ label, filters, values, unset, loadOptions, onChange, offerFixed = false }: Props) {
  if (filters.length === 0) {
    return null;
  }
  const choose = (filterId: string, value: FilterChoice | null) =>
    onChange([...values.filter((v) => v.filterId !== filterId), ...(value ? [{ filterId, value }] : [])]);
  return (
    <Group gap="xs" mt={4} role="group" aria-label={label}>
      {filters.map((filter) => {
        const value = values.find((v) => v.filterId === filter.id)?.value ?? null;
        return (
          <Group key={filter.id} gap={4} wrap="nowrap">
            <ValueChip
              filter={filter}
              value={value}
              unset={unset}
              loadOptions={loadOptions}
              onChange={(next) => choose(filter.id, next)}
            />
            {offerFixed && <FixOffer filter={filter} value={value} onChange={(next) => choose(filter.id, next)} />}
          </Group>
        );
      })}
    </Group>
  );
}

/** For a relative period, such as "Last 30 days", which moves as time passes: the days it covers today, to use instead. */
function FixOffer({
  filter,
  value,
  onChange,
}: {
  filter: ChartFilter;
  value: FilterChoice | null;
  onChange: (value: FilterChoice) => void;
}) {
  const fixed = value?.kind === 'date' ? fixedDates(value.time, localToday()) : null;
  if (!fixed) {
    return null;
  }
  // "On Dec 25, 2026" reads as a date alone here.
  const days = describeTime(fixed).replace(/^On /, '');
  const name = filter.name.trim() || 'Untitled filter';
  return (
    <Tooltip label="This period moves as time passes, so the document will show other days later." multiline maw={280}>
      <Button
        size="compact-xs"
        variant="subtle"
        aria-label={`Use ${days} for ${name} instead`}
        onClick={() => onChange({ kind: 'date', time: fixed })}
      >
        Use {days} instead
      </Button>
    </Tooltip>
  );
}

function ValueChip({
  filter,
  value,
  unset,
  loadOptions,
  onChange,
}: {
  filter: ChartFilter;
  value: FilterChoice | null;
  unset: string;
  loadOptions: (filter: ChartFilter) => Promise<TextOptions>;
  onChange: (value: FilterChoice | null) => void;
}) {
  const [opened, setOpened] = useState(false);
  const { closeOnEscape, onListOpen } = useListOpen();
  const options = useCallback(() => loadOptions(filter), [loadOptions, filter]);
  const name = filter.name.trim() || 'Untitled filter';
  const text = value ? describeChoice(value) : unset;
  const own = filter.kind === 'date' ? 'period' : 'value';

  const choose = (next: FilterChoice | null) => {
    setOpened(false);
    onChange(next);
  };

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
            rightSection={<AccordionChevron size={12} />}
            onClick={() => setOpened((o) => !o)}
            aria-label={`${name}: ${text}`}
            maw={360}
          >
            <Text span size="xs" fw={600} mr={4}>
              {name}:
            </Text>
            <Text span size="xs" truncate="end" fs={value ? undefined : 'italic'}>
              {text}
            </Text>
          </Button>
        </Popover.Target>
        <Popover.Dropdown>
          <ListOpenContext.Provider value={onListOpen}>
            <ValuePicker
              kind={filter.kind}
              value={value}
              loadOptions={filter.kind === 'text' ? options : undefined}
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
