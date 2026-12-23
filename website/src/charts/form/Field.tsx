import { Autocomplete, NumberInput, Select, Switch, TextInput } from '@mantine/core';
import { createContext, useContext } from 'react';

import { chartJsonSchema, type ChartConfig } from '../config';
import { schemasAt, type JsonSchema, type Path } from '../jsonSchema';
import type { ChartData } from '../resolve';
import type { Problem } from '../validate';
import { ConfigColorInput } from './ConfigColorInput';
import { getAt, isNumeric, setValue } from './edit';

const schema = chartJsonSchema() as JsonSchema;

/** The part of the format for one type of chart. */
const schemaFor = (type: string) =>
  [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].find((branch) => branch.properties?.type?.const === type) ?? schema;

interface FormState {
  config: ChartConfig;
  data: ChartData;
  problems: Problem[];
  change: (config: ChartConfig) => void;
}

export const FormContext = createContext<FormState | null>(null);

export function useChartForm(): FormState {
  const state = useContext(FormContext);
  if (!state) {
    throw new Error('This component only works inside ChartForm.');
  }
  return state;
}

/** Names for choices whose own name isn't clear enough. Others just get a capital letter. */
const choiceNames: Record<string, string> = {
  auto: 'Automatic',
  category: 'Categories',
  none: "Query's order",
  gap: 'Leave a gap',
  connect: 'Connect across',
  zero: 'Draw as zero',
  'name-value': 'Name and value',
  'name-percent': 'Name and percent',
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

interface FieldProps {
  path: Path;
  label: string;
  description?: string;
  placeholder?: string;
  /** What the chart does without this setting. Choosing it removes the setting. */
  fallback?: string | number | boolean;
  /**
   * How to edit the value. By default this comes from the config format, along
   * with the choices and limits.
   */
  kind?: 'column' | 'number-column' | 'color' | 'show';
  /** Suggestions for a text value. */
  suggestions?: string[];
  /** What to choose from, when it depends on the data. Clearing it goes back to the default. */
  options?: { value: string; label: string }[];
  /** Names for this field's choices, where the usual ones don't fit. */
  choiceLabels?: Record<string, string>;
  required?: boolean;
  /** Takes the focus when the box it's in opens, such as a popover. */
  autoFocus?: boolean;
}

/** Edits one setting. */
export function Field({
  path,
  label,
  description,
  placeholder,
  fallback,
  kind,
  suggestions,
  options,
  required,
  choiceLabels,
  autoFocus,
}: FieldProps) {
  const { config, data, problems, change } = useChartForm();
  const schemas = schemasAt(schemaFor(config.type), path);
  const value = getAt(config, path);
  const inList = typeof path.at(-1) === 'number';
  // Clearing a field removes its setting. An item in a list stays, until someone removes it.
  const set = (next: unknown) =>
    change(setValue(config, path, next === fallback || (next === '' && !inList) ? undefined : next));

  const problem = problems.find((item) => item.path.length === path.length && item.path.every((part, i) => part === path[i]));
  const common = {
    label,
    description,
    error: problem?.message,
    size: 'sm' as const,
    // Lets tests check that the form covers the whole format.
    'data-path': path.map((part) => (typeof part === 'number' ? '*' : part)).join('.'),
    // Mantine's focus trap starts here.
    ...(autoFocus && { 'data-autofocus': true }),
  };

  if (kind === 'column' || kind === 'number-column') {
    const names = data.columns.map((column) => column.name);
    const numbers = names.filter((_, i) => isNumeric(data, i));
    const columns =
      kind === 'number-column'
        ? [
            { group: 'Numbers', items: numbers },
            { group: 'Other columns', items: names.filter((name) => !numbers.includes(name)) },
          ].filter(({ items }) => items.length > 0)
        : names;
    return (
      <Select
        {...common}
        // Repeated names can't be chosen: the chart couldn't tell them apart.
        data={dedupe(columns)}
        value={(value as string | undefined) ?? null}
        placeholder={placeholder}
        onChange={(next) => set(next ?? undefined)}
        allowDeselect={false}
        clearable={!required}
        searchable={names.length > 10}
      />
    );
  }
  if (kind === 'color') {
    return (
      <ConfigColorInput
        {...common}
        placeholder={placeholder ?? 'Automatic'}
        value={(value as string | undefined) ?? ''}
        onChange={set}
      />
    );
  }
  if (kind === 'show') {
    return (
      <Select
        {...common}
        data={[
          { value: 'auto', label: 'Automatic' },
          { value: 'true', label: 'Show' },
          { value: 'false', label: 'Hide' },
        ]}
        value={value === undefined ? 'auto' : String(value)}
        onChange={(next) => set(next === 'auto' ? undefined : next === 'true')}
        allowDeselect={false}
      />
    );
  }

  if (options) {
    return (
      <Select
        {...common}
        data={options}
        value={(value as string | undefined) ?? null}
        placeholder={placeholder}
        onChange={(next) => set(next ?? undefined)}
        allowDeselect={false}
        clearable
      />
    );
  }

  const choices = [...new Set(schemas.flatMap((item) => item.enum ?? []))] as (string | number)[];
  if (choices.length > 0) {
    return (
      <Select
        {...common}
        data={choices.map((choice) => ({
          value: String(choice),
          label: choiceLabels?.[choice] ?? choiceNames[choice] ?? capitalize(String(choice)),
        }))}
        placeholder={placeholder}
        value={value === undefined ? (fallback === undefined ? null : String(fallback)) : String(value)}
        onChange={(next) => set(choices.find((choice) => String(choice) === next))}
        allowDeselect={false}
        // With no fallback to choose, this is the way back to the default.
        clearable={fallback === undefined}
      />
    );
  }
  const only = (type: string) => schemas.find((item) => item.type === type);
  if (only('boolean')) {
    return (
      <Switch
        {...common}
        checked={(value as boolean | undefined) ?? (fallback as boolean | undefined) ?? false}
        onChange={(event) => set(event.currentTarget.checked)}
      />
    );
  }
  const number = only('number') ?? only('integer');
  if (number) {
    return (
      <NumberInput
        {...common}
        placeholder={placeholder}
        value={(value as number | undefined) ?? ''}
        // While someone types "-" or "1.", this is text. Wait for a number.
        onChange={(next) => (next === '' || typeof next === 'number') && set(next)}
        min={number.minimum}
        max={number.maximum}
        allowDecimal={number.type === 'number'}
      />
    );
  }
  const text = {
    ...common,
    placeholder,
    value: (value as string | undefined) ?? '',
    maxLength: only('string')?.maxLength,
  };
  return suggestions ? (
    <Autocomplete {...text} data={suggestions} onChange={set} filter={({ options }) => options} />
  ) : (
    <TextInput {...text} onChange={(event) => set(event.currentTarget.value)} />
  );
}

type Options = string[] | { group: string; items: string[] }[];

function dedupe(options: Options): Options {
  return typeof options[0] === 'string'
    ? [...new Set(options as string[])]
    : (options as { group: string; items: string[] }[]).map(({ group, items }) => ({ group, items: [...new Set(items)] }));
}
