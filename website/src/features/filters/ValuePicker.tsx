import { Button, Group, Loader, SegmentedControl, Select, Stack, TagsInput, Text, TextInput } from '@mantine/core';
import { createContext, useContext, useEffect, useState } from 'react';

import { grainNames, grains as allGrains, type Grain } from './time';
import { TimePicker } from './TimePicker';
import { isEquals, numberPattern, type FilterChoice, type Kind } from './value';

/**
 * Told when a picker's own list opens and closes. A popover holding a picker
 * closes on Escape only while the list is closed, so Escape closes the list
 * first, keeping what's been chosen.
 */
export const ListOpenContext = createContext<(open: boolean) => void>(() => {});

/** For a popover holding a picker: whether to close on Escape, and the context's value. */
export function useListOpen() {
  const [open, setOpen] = useState(false);
  return { closeOnEscape: !open, onListOpen: setOpen };
}

/** Reports a list's opening and closing, and that it's closed when it goes. */
function useReportList() {
  const report = useContext(ListOpenContext);
  useEffect(() => () => report(false), [report]);
  return { onDropdownOpen: () => report(true), onDropdownClose: () => report(false) };
}

/** The values a text filter's picker offers. */
export interface TextOptions {
  values: string[];
  /** There are more than these. */
  more: boolean;
  /** Why values couldn't be read, if they couldn't. Typing still works. */
  problem?: string;
}

/**
 * Chooses a value for a filter of any kind. value is the one chosen, or else
 * what the SQL says. loadOptions reads a text filter's values when it opens.
 * grains are the units a time grain can be given, all of them unless some are named.
 */
export function ValuePicker({
  kind,
  value,
  loadOptions,
  grains = allGrains,
  onChange,
}: {
  kind: Kind;
  value: FilterChoice | null;
  loadOptions?: () => Promise<TextOptions>;
  grains?: Grain[];
  onChange: (value: FilterChoice) => void;
}) {
  switch (kind) {
    case 'date':
      return (
        <TimePicker
          value={value?.kind === 'date' ? value.time : null}
          onChange={(time) => onChange({ kind: 'date', time })}
        />
      );
    case 'text':
      return <TextPicker value={value} loadOptions={loadOptions} onChange={onChange} />;
    case 'number':
      return <NumberPicker value={value} onChange={onChange} />;
    case 'boolean':
      return <BooleanPicker value={value} onChange={onChange} />;
    case 'grain':
      return <GrainPicker grains={grains} value={value} onChange={onChange} />;
  }
}

function TextPicker({
  value,
  loadOptions,
  onChange,
}: {
  value: FilterChoice | null;
  loadOptions?: () => Promise<TextOptions>;
  onChange: (value: FilterChoice) => void;
}) {
  const [chosen, setChosen] = useState<string[]>(value?.kind === 'text' ? value.values : []);
  const [negated, setNegated] = useState(value?.kind === 'text' && value.negated);
  const [options, setOptions] = useState<TextOptions | null>(null);
  const list = useReportList();

  useEffect(() => {
    let current = true;
    loadOptions?.().then(
      (loaded) => current && setOptions(loaded),
      () => current && setOptions({ values: [], more: false, problem: 'Glint couldn’t read the values.' }),
    );
    return () => {
      current = false;
    };
  }, [loadOptions]);

  return (
    <Stack gap="xs" w={320}>
      <SegmentedControl
        size="xs"
        aria-label="Which rows"
        data={[
          { value: 'in', label: 'Is one of' },
          { value: 'not', label: 'Is not one of' },
        ]}
        value={negated ? 'not' : 'in'}
        onChange={(v) => setNegated(v === 'not')}
      />
      <TagsInput
        size="xs"
        label="Values"
        placeholder={chosen.length ? undefined : 'Search, or type a value'}
        data={options?.values ?? []}
        value={chosen}
        onChange={setChosen}
        // Values can hold commas, so only Enter adds one.
        splitChars={[]}
        limit={100}
        maxDropdownHeight={240}
        acceptValueOnBlur
        clearable
        comboboxProps={{ withinPortal: false }}
        {...list}
        rightSection={loadOptions && !options ? <Loader size={12} aria-label="Reading values" /> : undefined}
      />
      {options?.more && (
        <Text size="xs" c="dimmed">
          This column has more than {options.values.length} values. Type one that isn’t listed.
        </Text>
      )}
      {options?.problem && (
        <Text size="xs" c="red">
          {options.problem}
        </Text>
      )}
      <Group justify="space-between">
        <Button
          size="xs"
          variant={value?.kind === 'any' ? 'light' : 'subtle'}
          onClick={() => onChange({ kind: 'any' })}
        >
          Any
        </Button>
        <Button
          size="xs"
          disabled={chosen.length === 0}
          onClick={() => onChange({ kind: 'text', values: chosen, negated })}
        >
          Apply
        </Button>
      </Group>
    </Stack>
  );
}

type NumberMode = 'any' | 'equals' | 'between' | 'atLeast' | 'over' | 'atMost' | 'under';

const numberModes: { value: NumberMode; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'equals', label: 'Equals' },
  { value: 'between', label: 'Between' },
  { value: 'atLeast', label: 'At least' },
  { value: 'over', label: 'Over' },
  { value: 'atMost', label: 'At most' },
  { value: 'under', label: 'Under' },
];

/** The fields for a number value, filled in from it where it fits. */
function numberFields(value: FilterChoice | null): { mode: NumberMode; a: string; b: string } {
  if (value?.kind !== 'number') {
    return { mode: value?.kind === 'any' ? 'any' : 'equals', a: '', b: '' };
  }
  const { from, to } = value;
  if (isEquals(value)) {
    return { mode: 'equals', a: from!.value, b: '' };
  }
  if (from && to) {
    return { mode: 'between', a: from.value, b: to.value };
  }
  if (from) {
    return { mode: from.inclusive ? 'atLeast' : 'over', a: from.value, b: '' };
  }
  return { mode: to?.inclusive ? 'atMost' : 'under', a: to?.value ?? '', b: '' };
}

function NumberPicker({ value, onChange }: { value: FilterChoice | null; onChange: (value: FilterChoice) => void }) {
  const [fields, setFields] = useState(() => numberFields(value));
  const list = useReportList();
  const set = (change: Partial<typeof fields>) => setFields((f) => ({ ...f, ...change }));
  const a = fields.a.trim();
  const b = fields.b.trim();
  const valid = (n: string) => numberPattern.test(n);
  const problem = (n: string) => (n && !valid(n) ? 'Enter a number, such as 10 or 9.99' : undefined);

  let choice: FilterChoice | null = null;
  switch (fields.mode) {
    case 'any':
      choice = { kind: 'any' };
      break;
    case 'equals':
      choice = valid(a)
        ? { kind: 'number', from: { value: a, inclusive: true }, to: { value: a, inclusive: true } }
        : null;
      break;
    case 'between':
      choice =
        valid(a) && valid(b) && Number(a) <= Number(b)
          ? { kind: 'number', from: { value: a, inclusive: true }, to: { value: b, inclusive: true } }
          : null;
      break;
    case 'atLeast':
    case 'over':
      choice = valid(a) ? { kind: 'number', from: { value: a, inclusive: fields.mode === 'atLeast' }, to: null } : null;
      break;
    case 'atMost':
    case 'under':
      choice = valid(a) ? { kind: 'number', from: null, to: { value: a, inclusive: fields.mode === 'atMost' } } : null;
  }

  return (
    <Stack gap="xs" w={260}>
      <Select
        size="xs"
        label="Show rows where it’s"
        data={numberModes}
        value={fields.mode}
        allowDeselect={false}
        comboboxProps={{ withinPortal: false }}
        {...list}
        onChange={(mode) => mode && set({ mode: mode as NumberMode })}
      />
      {fields.mode !== 'any' && (
        <Group gap="xs" grow wrap="nowrap">
          <TextInput
            size="xs"
            label={fields.mode === 'between' ? 'From' : 'Number'}
            inputMode="decimal"
            value={fields.a}
            error={problem(a)}
            onChange={(e) => set({ a: e.currentTarget.value })}
          />
          {fields.mode === 'between' && (
            <TextInput
              size="xs"
              label="To"
              inputMode="decimal"
              value={fields.b}
              error={problem(b) ?? (valid(a) && valid(b) && Number(a) > Number(b) ? 'At least From' : undefined)}
              onChange={(e) => set({ b: e.currentTarget.value })}
            />
          )}
        </Group>
      )}
      {fields.mode === 'between' && (
        <Text size="xs" c="dimmed">
          Includes both numbers
        </Text>
      )}
      <Button size="xs" disabled={!choice} onClick={() => choice && onChange(choice)}>
        Apply
      </Button>
    </Stack>
  );
}

function BooleanPicker({ value, onChange }: { value: FilterChoice | null; onChange: (value: FilterChoice) => void }) {
  const choices: { label: string; value: FilterChoice }[] = [
    { label: 'Any', value: { kind: 'any' } },
    { label: 'True', value: { kind: 'boolean', value: true } },
    { label: 'False', value: { kind: 'boolean', value: false } },
  ];
  const isCurrent = (c: FilterChoice) =>
    value?.kind === c.kind &&
    (c.kind !== 'boolean' || (value.kind === 'boolean' && value.value === c.value && !value.orEmpty));
  return (
    <Stack gap={2} miw={140} role="group" aria-label="True or false">
      {choices.map(({ label, value: choice }) => (
        <Button
          key={label}
          size="compact-sm"
          variant={isCurrent(choice) ? 'light' : 'subtle'}
          color={isCurrent(choice) ? undefined : 'gray'}
          justify="flex-start"
          onClick={() => onChange(choice)}
        >
          {label}
        </Button>
      ))}
    </Stack>
  );
}

/** The units a chart's time can be grouped by. */
function GrainPicker({
  grains,
  value,
  onChange,
}: {
  grains: Grain[];
  value: FilterChoice | null;
  onChange: (value: FilterChoice) => void;
}) {
  return (
    <Stack gap={2} miw={140} role="group" aria-label="Group time by">
      {grains.map((unit) => {
        const current = value?.kind === 'grain' && value.unit === unit;
        return (
          <Button
            key={unit}
            size="compact-sm"
            variant={current ? 'light' : 'subtle'}
            color={current ? undefined : 'gray'}
            justify="flex-start"
            aria-pressed={current}
            onClick={() => onChange({ kind: 'grain', unit })}
          >
            {grainNames[unit]}
          </Button>
        );
      })}
    </Stack>
  );
}
