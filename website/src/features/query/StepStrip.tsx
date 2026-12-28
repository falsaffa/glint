import {
  Autocomplete,
  Box,
  Button,
  CloseButton,
  Group,
  Menu,
  Popover,
  ScrollArea,
  Select,
  Stack,
  TagsInput,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { Selection } from '../../components/CodeEditor';
import { insertStage, removeStage, replaceStage, stageSpans, swapStages } from './pipeline';
import {
  emptyForm,
  fieldsInto,
  FormError,
  formKinds,
  shapes,
  stepLabel,
  units,
  writeForm,
  type Fields,
  type GroupForm,
  type GroupOp,
  type MatchCondition,
  type MatchForm,
  type MatchOp,
  type SortForm,
  type StepForm,
  type StepsReading,
  type ValueType,
} from './steps';

interface Props {
  query: string;
  /** Null until the steps are first read. */
  reading: StepsReading | null;
  /** Whether this person can change the query. Others see the steps as words. */
  canEdit: boolean;
  /** The connection's time zone, which dates are grouped and matched in. */
  zone: string;
  /** The step the results stop after, counted from 1, or null for all of them. */
  stopAfter: number | null;
  /** Changes the query, as one change in the editor, and selects part of it. */
  onQuery: (query: string, select: Selection) => void;
  onSelect: (select: Selection) => void;
  onStopAfter: (step: number | null) => void;
}

/** A form being filled in: for the step at `at`, or for a new one put there. */
interface Editing {
  /** The step the form opens under, or "end" for + Step. */
  anchor: number | 'end';
  at: number;
  replace: boolean;
  form: StepForm;
}

/**
 * The steps of a MongoDB pipeline, in the strip above the query. Every change
 * made here is a change to the query's text.
 */
export function StepStrip({ query, reading, canEdit, zone, stopAfter, onQuery, onSelect, onStopAfter }: Props) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const buttons = useRef(new Map<number | 'end', HTMLElement>());
  const anchor = editing?.anchor;
  // The step being changed stays in view.
  useEffect(() => {
    if (anchor !== undefined) {
      buttons.current.get(anchor)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, [anchor]);

  if (!reading) {
    return <Box flex={1} />;
  }
  if (reading.unreadable) {
    return (
      <Tooltip label={reading.unreadable} multiline maw={360}>
        <Text size="sm" c="dimmed" flex={1} truncate tabIndex={0}>
          Glint can’t read the steps in this query
        </Text>
      </Tooltip>
    );
  }
  const { steps } = reading;
  // Where each step is now. The server's reading may be from a moment ago.
  const spans = stageSpans(query);
  const spanOf = (i: number) => spans?.[i] ?? steps[i]!;
  const count = spans?.length ?? steps.length;

  const open = (i: number) => {
    const step = steps[i]!;
    onSelect({ ...spanOf(i), focus: false });
    if (canEdit && step.form) {
      setEditing({ anchor: i, at: i, replace: true, form: step.form });
    }
  };
  const add = (anchor: number | 'end', at: number, kind: StepForm['kind']) =>
    setEditing({ anchor, at, replace: false, form: emptyForm(kind) });
  const addShape = (at: number, shape: (typeof shapes)[number]) => {
    const edit = insertStage(query, at, shape.stage);
    if (edit) {
      const from = edit.from + shape.stage.indexOf(shape.select);
      onQuery(edit.query, { from, to: from + shape.select.length, focus: true });
    }
  };
  const addItems = (anchor: number | 'end', at: number) => (
    <>
      {formKinds.map(({ kind, label }) => (
        <Menu.Item key={kind} onClick={() => add(anchor, at, kind)}>
          {label}
        </Menu.Item>
      ))}
      <Menu.Divider />
      {shapes.map((shape) => (
        <Menu.Item key={shape.label} onClick={() => addShape(at, shape)}>
          {shape.label}
        </Menu.Item>
      ))}
    </>
  );
  const form = (key: number | 'end') =>
    editing?.anchor === key ? (
      <StepFormFields
        key={`${editing.anchor}-${editing.at}-${editing.replace}`}
        editing={editing}
        fields={fieldsInto(reading, editing.at)}
        onCancel={() => setEditing(null)}
        onSubmit={(stage) => {
          const edit = editing.replace ? replaceStage(query, editing.at, stage) : insertStage(query, editing.at, stage);
          if (edit) {
            onQuery(edit.query, { from: edit.from, to: edit.to, focus: false });
          }
          setEditing(null);
        }}
        zone={zone}
      />
    ) : null;

  return (
    <Group gap={6} wrap="nowrap" flex={1} miw={0}>
      <ScrollArea type="hover" scrollbarSize={4} flex={1} miw={0} aria-label="Steps">
        <Group gap={4} wrap="nowrap" py={2}>
          {steps.map((step, i) => {
            const label = stepLabel(step);
            const later = stopAfter !== null && i >= stopAfter;
            return (
              <Group key={i} gap={4} wrap="nowrap" opacity={later ? 0.5 : undefined}>
                {i > 0 && (
                  <Text c="dimmed" size="sm" aria-hidden>
                    ›
                  </Text>
                )}
                <Popover
                  opened={editing?.anchor === i}
                  onChange={(opened) => !opened && setEditing(null)}
                  position="bottom-start"
                  trapFocus
                  shadow="md"
                >
                  <Popover.Target>
                    <Button.Group
                      ref={(el: HTMLDivElement | null) => {
                        if (el) buttons.current.set(i, el);
                        else buttons.current.delete(i);
                      }}
                    >
                      <Tooltip label={label} openDelay={500} disabled={label.length < 40}>
                        <Button
                          size="compact-sm"
                          variant="default"
                          maw={280}
                          onClick={() => open(i)}
                          aria-label={`Step ${i + 1}: ${label}`}
                          styles={{ label: { overflow: 'hidden', textOverflow: 'ellipsis' } }}
                        >
                          <Text span size="sm" fw={600} mr={6}>
                            {i + 1}
                          </Text>
                          {label}
                        </Button>
                      </Tooltip>
                      {canEdit && (
                        <Menu position="bottom-end" withinPortal>
                          <Menu.Target>
                            <Button size="compact-sm" variant="default" px={6} aria-label={`Actions for step ${i + 1}`}>
                              ⋯
                            </Button>
                          </Menu.Target>
                          <Menu.Dropdown>
                            {step.form ? (
                              <Menu.Item onClick={() => open(i)}>Change…</Menu.Item>
                            ) : (
                              <Menu.Item disabled>The form can’t take this step: change it in the query</Menu.Item>
                            )}
                            <Menu.Item onClick={() => onStopAfter(i + 1)}>See the results after this step</Menu.Item>
                            <Menu.Divider />
                            <Menu.Sub>
                              <Menu.Sub.Target>
                                <Menu.Sub.Item>Add a step after</Menu.Sub.Item>
                              </Menu.Sub.Target>
                              <Menu.Sub.Dropdown>{addItems(i, i + 1)}</Menu.Sub.Dropdown>
                            </Menu.Sub>
                            <Menu.Item disabled={i === 0} onClick={() => move(i, i - 1)}>
                              Move earlier
                            </Menu.Item>
                            <Menu.Item disabled={i >= count - 1} onClick={() => move(i, i + 1)}>
                              Move later
                            </Menu.Item>
                            <Menu.Item color="red" onClick={() => remove(i)}>
                              Remove
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                      )}
                    </Button.Group>
                  </Popover.Target>
                  <Popover.Dropdown>{form(i)}</Popover.Dropdown>
                </Popover>
              </Group>
            );
          })}
          {canEdit && (
            <Popover
              opened={editing?.anchor === 'end'}
              onChange={(opened) => !opened && setEditing(null)}
              position="bottom-start"
              trapFocus
              shadow="md"
            >
              <Popover.Target>
                <Box
                  ref={(el: HTMLDivElement | null) => {
                    if (el) buttons.current.set('end', el);
                    else buttons.current.delete('end');
                  }}
                >
                  <Menu position="bottom-start" withinPortal>
                    <Menu.Target>
                      <Button size="compact-sm" variant="subtle" color="gray">
                        + Step
                      </Button>
                    </Menu.Target>
                    <Menu.Dropdown>{addItems('end', count)}</Menu.Dropdown>
                  </Menu>
                </Box>
              </Popover.Target>
              <Popover.Dropdown>{form('end')}</Popover.Dropdown>
            </Popover>
          )}
        </Group>
      </ScrollArea>
      {stopAfter !== null && (
        <Group gap={4} wrap="nowrap">
          <Text size="sm" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
            After step {stopAfter} of {count}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={() => onStopAfter(null)}>
            Show all steps
          </Button>
        </Group>
      )}
    </Group>
  );

  function move(i: number, j: number) {
    const edit = swapStages(query, i, j);
    if (edit) {
      onQuery(edit.query, { from: edit.from, to: edit.to, focus: false });
    }
  }

  function remove(i: number) {
    const next = removeStage(query, i);
    if (next !== null) {
      const at = stageSpans(next)?.[Math.min(i, count - 2)];
      onQuery(next, at ? { ...at, focus: false } : { from: 0, to: 0, focus: false });
    }
  }
}

interface FormProps {
  editing: Editing;
  fields: Fields;
  zone: string;
  onSubmit: (stage: string) => void;
  onCancel: () => void;
}

/** A field's list of choices opens inside the form, so choosing one isn't a click outside it. */
const inPopover = { withinPortal: false };

const titles: Record<StepForm['kind'], string> = { group: 'Group', match: 'Match', sort: 'Sort', limit: 'Limit' };

/** A step's form. What it writes replaces the step, or goes in as a new one. */
function StepFormFields({ editing, fields, zone, onSubmit, onCancel }: FormProps) {
  const [form, setForm] = useState<StepForm>(editing.form);
  const [error, setError] = useState<string | null>(null);
  const names = fields?.map((f) => f.name) ?? [];
  const typeOf = (name: string) => fields?.find((f) => f.name === name)?.type ?? '';

  let body: ReactNode;
  switch (form.kind) {
    case 'group':
      body = <GroupFields form={form.form} names={names} typeOf={typeOf} onChange={(f) => setForm({ kind: 'group', form: f })} />;
      break;
    case 'match':
      body = <MatchFields form={form.form} names={names} typeOf={typeOf} onChange={(f) => setForm({ kind: 'match', form: f })} />;
      break;
    case 'sort':
      body = <SortFields form={form.form} names={names} onChange={(f) => setForm({ kind: 'sort', form: f })} />;
      break;
    case 'limit':
      body = (
        <TextInput
          label="Limit to"
          inputMode="numeric"
          value={form.form.limit}
          onChange={(e) => setForm({ kind: 'limit', form: { limit: e.currentTarget.value } })}
          data-autofocus
        />
      );
      break;
  }

  return (
    <form
      aria-label={`${titles[form.kind]} step`}
      onSubmit={(e) => {
        e.preventDefault();
        try {
          onSubmit(writeForm(form, zone));
        } catch (err) {
          if (!(err instanceof FormError)) {
            throw err;
          }
          setError(err.message);
        }
      }}
    >
      <Stack gap="sm" w={460} maw="calc(100vw - 32px)">
        <Text fw={600} size="sm">
          {titles[form.kind]}
        </Text>
        {fields === null && form.kind !== 'limit' && (
          <Text size="xs" c="dimmed">
            Glint can’t tell which fields come out of the step before, so type their names.
          </Text>
        )}
        {body}
        {error && (
          <Text size="sm" c="red" role="alert">
            {error}
          </Text>
        )}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="compact-sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="compact-sm">
            {editing.replace ? 'Change step' : 'Add step'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/** A row's button that takes it away. */
function RemoveRow({ label, onClick }: { label: string; onClick: () => void }) {
  return <CloseButton size="sm" aria-label={label} onClick={onClick} />;
}

function AddRow({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <Button size="compact-xs" variant="subtle" onClick={onClick} style={{ alignSelf: 'flex-start' }}>
      {children}
    </Button>
  );
}

const replaced = <T,>(list: T[], i: number, item: T) => list.map((x, j) => (j === i ? item : x));
const without = <T,>(list: T[], i: number) => list.filter((_, j) => j !== i);

const opLabels: { value: GroupOp; label: string }[] = [
  { value: 'count', label: 'Count' },
  { value: 'sum', label: 'Sum' },
  { value: 'avg', label: 'Average' },
  { value: 'min', label: 'Smallest' },
  { value: 'max', label: 'Largest' },
];

const unitLabels = [{ value: 'none', label: 'Each value' }, ...units.map((u) => ({ value: u, label: `By ${u}` }))];

interface FieldsProps<F> {
  form: F;
  names: string[];
  typeOf: (name: string) => string;
  onChange: (form: F) => void;
}

function GroupFields({ form, names, typeOf, onChange }: FieldsProps<GroupForm>) {
  return (
    <>
      <Stack gap={6}>
        <Text size="sm" fw={500}>
          Group by
        </Text>
        {form.keys.length === 0 && (
          <Text size="xs" c="dimmed">
            Nothing: one row for everything.
          </Text>
        )}
        {form.keys.map((key, i) => {
          const type = typeOf(key.field);
          return (
            <Group key={i} gap="xs" wrap="nowrap">
              <Autocomplete
                comboboxProps={inPopover}
                aria-label={`Group by field ${i + 1}`}
                placeholder="Field"
                data={names}
                value={key.field}
                onChange={(field) => onChange({ ...form, keys: replaced(form.keys, i, { ...key, field }) })}
                flex={1}
                data-autofocus={i === 0 ? true : undefined}
              />
              {(type === 'date' || type === '' || key.unit) && (
                <Select
                  comboboxProps={inPopover}
                  aria-label={`Unit of field ${i + 1}`}
                  data={unitLabels}
                  value={key.unit || 'none'}
                  allowDeselect={false}
                  onChange={(unit) =>
                    onChange({ ...form, keys: replaced(form.keys, i, { ...key, unit: unit === 'none' || !unit ? '' : unit }) })
                  }
                  w={130}
                />
              )}
              <RemoveRow label={`Remove field ${i + 1}`} onClick={() => onChange({ ...form, keys: without(form.keys, i) })} />
            </Group>
          );
        })}
        <AddRow onClick={() => onChange({ ...form, keys: [...form.keys, { name: '', field: '', unit: '', timeZone: '' }] })}>
          Add a field to group by
        </AddRow>
      </Stack>
      <Stack gap={6}>
        <Text size="sm" fw={500}>
          Work out
        </Text>
        {form.values.map((value, i) => (
          <Group key={i} gap="xs" wrap="nowrap">
            <Select
              comboboxProps={inPopover}
              aria-label={`What to work out ${i + 1}`}
              data={opLabels}
              value={value.op}
              allowDeselect={false}
              onChange={(op) => op && onChange({ ...form, values: replaced(form.values, i, { ...value, op: op as GroupOp }) })}
              w={120}
            />
            {value.op !== 'count' && (
              <Autocomplete
                comboboxProps={inPopover}
                aria-label={`Of field ${i + 1}`}
                placeholder="Field"
                data={names}
                value={value.field}
                onChange={(field) => onChange({ ...form, values: replaced(form.values, i, { ...value, field }) })}
                flex={1}
              />
            )}
            <TextInput
              aria-label={`Name ${i + 1}`}
              placeholder={value.op === 'count' ? 'count' : value.field.split('.').at(-1) || 'Name'}
              value={value.name}
              onChange={(e) => onChange({ ...form, values: replaced(form.values, i, { ...value, name: e.currentTarget.value }) })}
              w={value.op === 'count' ? undefined : 110}
              flex={value.op === 'count' ? 1 : undefined}
            />
            <RemoveRow label={`Remove value ${i + 1}`} onClick={() => onChange({ ...form, values: without(form.values, i) })} />
          </Group>
        ))}
        <AddRow onClick={() => onChange({ ...form, values: [...form.values, { name: '', op: 'sum', field: '' }] })}>
          Add something to work out
        </AddRow>
      </Stack>
    </>
  );
}

const matchOps: Record<ValueType, { value: MatchOp; label: string }[]> = {
  string: [
    { value: 'is', label: 'is' },
    { value: 'is_not', label: 'is not' },
    { value: 'one_of', label: 'is one of' },
  ],
  number: [
    { value: 'is', label: 'is' },
    { value: 'is_not', label: 'is not' },
    { value: 'one_of', label: 'is one of' },
    { value: 'more_than', label: 'more than' },
    { value: 'less_than', label: 'less than' },
    { value: 'between', label: 'between' },
  ],
  bool: [
    { value: 'is', label: 'is' },
    { value: 'is_not', label: 'is not' },
  ],
  date: [
    { value: 'since', label: 'since' },
    { value: 'before', label: 'before' },
  ],
};

const typeLabels: { value: ValueType; label: string }[] = [
  { value: 'string', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'bool', label: 'True or false' },
  { value: 'date', label: 'Date' },
];

const knownTypes = new Set<string>(['string', 'number', 'bool', 'date']);

/** A condition with a new field, taking the field's type when Glint knows it. */
function withField(c: MatchCondition, field: string, type: string): MatchCondition {
  const next = knownTypes.has(type) ? (type as ValueType) : c.type;
  return withType({ ...c, field }, next);
}

function withType(c: MatchCondition, type: ValueType): MatchCondition {
  if (type === c.type) {
    return c;
  }
  const op = matchOps[type].some((o) => o.value === c.op) ? c.op : matchOps[type][0]!.value;
  return { ...c, type, op, values: type === 'bool' ? ['true'] : [''] };
}

function MatchFields({ form, names, typeOf, onChange }: FieldsProps<MatchForm>) {
  const change = (i: number, c: MatchCondition) => onChange({ conditions: replaced(form.conditions, i, c) });
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Keep the documents where
      </Text>
      {form.conditions.map((c, i) => {
        const known = knownTypes.has(typeOf(c.field));
        const values = (() => {
          switch (true) {
            case c.op === 'one_of':
              return (
                <TagsInput
                  comboboxProps={inPopover}
                  aria-label={`Values ${i + 1}`}
                  placeholder="Type a value, then Enter"
                  value={c.values}
                  onChange={(values) => change(i, { ...c, values })}
                  flex={1}
                />
              );
            case c.op === 'between':
              return (
                <Group gap={4} wrap="nowrap" flex={1}>
                  <TextInput aria-label={`From ${i + 1}`} value={c.values[0] ?? ''} onChange={(e) => change(i, { ...c, values: [e.currentTarget.value, c.values[1] ?? ''] })} />
                  <Text size="sm">and</Text>
                  <TextInput aria-label={`To ${i + 1}`} value={c.values[1] ?? ''} onChange={(e) => change(i, { ...c, values: [c.values[0] ?? '', e.currentTarget.value] })} />
                </Group>
              );
            case c.type === 'bool':
              return (
                <Select
                  comboboxProps={inPopover}
                  aria-label={`Value ${i + 1}`}
                  data={['true', 'false']}
                  value={c.values[0] ?? 'true'}
                  allowDeselect={false}
                  onChange={(v) => v && change(i, { ...c, values: [v] })}
                  flex={1}
                />
              );
            default:
              return (
                <TextInput
                  aria-label={`Value ${i + 1}`}
                  placeholder={c.type === 'date' ? '2026-01-01' : undefined}
                  value={c.values[0] ?? ''}
                  onChange={(e) => change(i, { ...c, values: [e.currentTarget.value] })}
                  flex={1}
                />
              );
          }
        })();
        return (
          <Stack key={i} gap={4}>
            <Group gap="xs" wrap="nowrap">
              <Autocomplete
                comboboxProps={inPopover}
                aria-label={`Field ${i + 1}`}
                placeholder="Field"
                data={names}
                value={c.field}
                onChange={(field) => change(i, withField(c, field, typeOf(field)))}
                flex={1}
                data-autofocus={i === 0 ? true : undefined}
              />
              {!known && (
                <Select
                  comboboxProps={inPopover}
                  aria-label={`Type of field ${i + 1}`}
                  data={typeLabels}
                  value={c.type}
                  allowDeselect={false}
                  onChange={(type) => type && change(i, withType(c, type as ValueType))}
                  w={130}
                />
              )}
              <Select
                comboboxProps={inPopover}
                aria-label={`How to compare field ${i + 1}`}
                data={matchOps[c.type]}
                value={c.op}
                allowDeselect={false}
                onChange={(op) => op && change(i, { ...c, op: op as MatchOp, values: op === 'between' ? [c.values[0] ?? '', ''] : c.values.slice(0, 1) })}
                w={120}
              />
              <RemoveRow label={`Remove condition ${i + 1}`} onClick={() => onChange({ conditions: without(form.conditions, i) })} />
            </Group>
            <Group gap="xs" wrap="nowrap" pl="md">
              {values}
            </Group>
          </Stack>
        );
      })}
      <AddRow onClick={() => onChange({ conditions: [...form.conditions, { field: '', op: 'is', type: 'string', values: [''] }] })}>
        Add a condition
      </AddRow>
    </Stack>
  );
}

function SortFields({ form, names, onChange }: Omit<FieldsProps<SortForm>, 'typeOf'>) {
  return (
    <Stack gap={6}>
      {form.keys.map((key, i) => (
        <Group key={i} gap="xs" wrap="nowrap">
          <Autocomplete
            comboboxProps={inPopover}
            aria-label={`Sort by field ${i + 1}`}
            placeholder="Field"
            data={names}
            value={key.field}
            onChange={(field) => onChange({ keys: replaced(form.keys, i, { ...key, field }) })}
            flex={1}
            data-autofocus={i === 0 ? true : undefined}
          />
          <Select
            comboboxProps={inPopover}
            aria-label={`Order of field ${i + 1}`}
            data={[
              { value: 'up', label: 'Ascending' },
              { value: 'down', label: 'Descending' },
            ]}
            value={key.descending ? 'down' : 'up'}
            allowDeselect={false}
            onChange={(v) => onChange({ keys: replaced(form.keys, i, { ...key, descending: v === 'down' }) })}
            w={130}
          />
          <RemoveRow label={`Remove field ${i + 1}`} onClick={() => onChange({ keys: without(form.keys, i) })} />
        </Group>
      ))}
      <AddRow onClick={() => onChange({ keys: [...form.keys, { field: '', descending: false }] })}>Add a field to sort by</AddRow>
    </Stack>
  );
}

