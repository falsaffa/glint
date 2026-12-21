import { Button, Divider, Group, NumberInput, SegmentedControl, Select, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';

import { canonicalJson } from '../query/changes';
import { dayAfter, dayBefore, describeTime, units, type TimeValue, type Unit } from './time';

const presets: TimeValue[] = [
  { kind: 'all' },
  { kind: 'relative', relative: 'this', count: 0, unit: 'day' },
  { kind: 'relative', relative: 'previous', count: 0, unit: 'day' },
  { kind: 'relative', relative: 'last', count: 7, unit: 'day' },
  { kind: 'relative', relative: 'last', count: 30, unit: 'day' },
  { kind: 'relative', relative: 'this', count: 0, unit: 'week' },
  { kind: 'relative', relative: 'this', count: 0, unit: 'month' },
  { kind: 'relative', relative: 'previous', count: 0, unit: 'month' },
  { kind: 'relative', relative: 'this', count: 0, unit: 'quarter' },
  { kind: 'relative', relative: 'previous', count: 0, unit: 'quarter' },
  { kind: 'relative', relative: 'this', count: 0, unit: 'year' },
  { kind: 'relative', relative: 'previous', count: 0, unit: 'year' },
];

type Mode = 'between' | 'since' | 'before' | 'last';

/** The custom fields, filled in from the current period where it fits. */
function initial(value: TimeValue | null) {
  const fields = { mode: 'between' as Mode, from: '', to: '', count: 30 as number | string, unit: 'day' as Unit };
  if (value?.kind === 'relative' && value.relative === 'last') {
    return { ...fields, mode: 'last' as Mode, count: value.count, unit: value.unit };
  }
  if (value?.kind === 'absolute') {
    const from = value.from?.value.slice(0, 10) ?? '';
    const to = value.to
      ? value.to.inclusive
        ? value.to.value.slice(0, 10)
        : dayBefore(value.to.value.slice(0, 10))
      : '';
    const mode: Mode = from && to ? 'between' : from ? 'since' : 'before';
    return { ...fields, mode, from, to: mode === 'before' && value.to ? value.to.value.slice(0, 10) : to };
  }
  return fields;
}

const same = (a: TimeValue | null, b: TimeValue) => a !== null && canonicalJson(a) === canonicalJson(b);

/** Chooses a period: a common one, or dates and a number of days of one's own. */
export function TimePicker({ value, onChange }: { value: TimeValue | null; onChange: (value: TimeValue) => void }) {
  const [fields, setFields] = useState(() => initial(value));
  const set = (change: Partial<typeof fields>) => setFields((f) => ({ ...f, ...change }));
  const count = Number(fields.count);

  let custom: TimeValue | null = null;
  switch (fields.mode) {
    case 'between':
      if (fields.from && fields.to && fields.to >= fields.from) {
        custom = {
          kind: 'absolute',
          from: { value: fields.from, inclusive: true },
          // Through the whole of the last day.
          to: { value: dayAfter(fields.to), inclusive: false },
        };
      }
      break;
    case 'since':
      custom = fields.from ? { kind: 'absolute', from: { value: fields.from, inclusive: true }, to: null } : null;
      break;
    case 'before':
      custom = fields.to ? { kind: 'absolute', from: null, to: { value: fields.to, inclusive: false } } : null;
      break;
    case 'last':
      custom =
        Number.isInteger(count) && count >= 1 && count <= 10000
          ? { kind: 'relative', relative: 'last', count, unit: fields.unit }
          : null;
  }

  return (
    <Group align="flex-start" gap="md" wrap="nowrap">
      <Stack gap={2} miw={150} role="group" aria-label="Common periods">
        {presets.map((preset) => (
          <Button
            key={canonicalJson(preset)}
            size="compact-sm"
            variant={same(value, preset) ? 'light' : 'subtle'}
            color={same(value, preset) ? undefined : 'gray'}
            justify="flex-start"
            onClick={() => onChange(preset)}
          >
            {describeTime(preset)}
          </Button>
        ))}
      </Stack>
      <Divider orientation="vertical" />
      <Stack gap="xs" w={250}>
        <Text size="sm" fw={500}>
          Custom period
        </Text>
        <SegmentedControl
          size="xs"
          aria-label="Kind of period"
          data={[
            { value: 'between', label: 'Between' },
            { value: 'since', label: 'Since' },
            { value: 'before', label: 'Before' },
            { value: 'last', label: 'Last' },
          ]}
          value={fields.mode}
          onChange={(mode) => set({ mode: mode as Mode })}
        />
        {(fields.mode === 'between' || fields.mode === 'since') && (
          <TextInput
            type="date"
            size="xs"
            label={fields.mode === 'since' ? 'Since' : 'From'}
            value={fields.from}
            onChange={(e) => set({ from: e.currentTarget.value })}
          />
        )}
        {fields.mode === 'between' && (
          <TextInput
            type="date"
            size="xs"
            label="To"
            description="Includes this whole day"
            value={fields.to}
            error={fields.from && fields.to && fields.to < fields.from ? 'Choose a day after the start' : undefined}
            onChange={(e) => set({ to: e.currentTarget.value })}
          />
        )}
        {fields.mode === 'before' && (
          <TextInput
            type="date"
            size="xs"
            label="Before"
            value={fields.to}
            onChange={(e) => set({ to: e.currentTarget.value })}
          />
        )}
        {fields.mode === 'last' && (
          <Group gap="xs" grow>
            <NumberInput
              size="xs"
              label="Number"
              min={1}
              max={10000}
              allowDecimal={false}
              value={fields.count}
              onChange={(n) => set({ count: n })}
            />
            <Select
              size="xs"
              label="Of"
              data={units.map((u) => ({ value: u, label: `${u}s` }))}
              value={fields.unit}
              allowDeselect={false}
              comboboxProps={{ withinPortal: false }}
              onChange={(u) => u && set({ unit: u as Unit })}
            />
          </Group>
        )}
        {fields.mode === 'last' && (
          <Text size="xs" c="dimmed">
            From that long before now, onward
          </Text>
        )}
        <Button size="xs" disabled={!custom} onClick={() => custom && onChange(custom)}>
          Apply
        </Button>
      </Stack>
    </Group>
  );
}
