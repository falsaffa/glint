import { Select, SimpleGrid } from '@mantine/core';

import type { Format } from '../config';
import type { Path } from '../jsonSchema';
import { getAt, setValue } from './edit';
import { Field, useChartForm } from './Field';

const datePatterns = ['MMM D, YYYY', 'MMM D', 'MMM YYYY', 'YYYY-MM-DD', '[Q]Q YYYY', 'YYYY', 'MMM D, HH:mm', 'HH:mm'];

/** What each format starts with. */
const starters: Record<Format['type'], Format> = {
  number: { type: 'number' },
  currency: { type: 'currency', currency: 'USD' },
  percent: { type: 'percent' },
  date: { type: 'date', pattern: 'MMM D, YYYY' },
};

interface Props {
  path: Path;
  label: string;
  /** Only X values can be dates. */
  dates?: boolean;
}

/** Chooses how values are written. The fields depend on the kind of format. */
export function FormatFields({ path, label, dates = false }: Props) {
  const { config, change } = useChartForm();
  const format = getAt(config, path) as Format | undefined;

  function changeType(type: string | null) {
    if (type === 'auto' || type === null) {
      change(setValue(config, path, undefined));
      return;
    }
    const next = { ...starters[type as Format['type']] };
    if (format && 'decimals' in format && next.type !== 'date') {
      next.decimals = format.decimals;
    }
    change(setValue(config, path, next));
  }

  return (
    <>
      <Select
        label={label}
        size="sm"
        data-path={[...path, 'type'].map((part) => (typeof part === 'number' ? '*' : part)).join('.')}
        data={[
          { value: 'auto', label: 'Automatic' },
          { value: 'number', label: 'Number' },
          { value: 'currency', label: 'Currency' },
          { value: 'percent', label: 'Percent' },
          ...(dates ? [{ value: 'date', label: 'Date' }] : []),
        ]}
        value={format?.type ?? 'auto'}
        onChange={changeType}
        allowDeselect={false}
      />
      {format?.type === 'date' && (
        <Field
          path={[...path, 'pattern']}
          label="Date pattern"
          description="MMM is Jan, D is 5, and YYYY is 2026"
          suggestions={datePatterns}
        />
      )}
      {format && format.type !== 'date' && (
        <SimpleGrid cols={2} spacing="sm" verticalSpacing="sm">
          {format.type === 'currency' && (
            <Field path={[...path, 'currency']} label="Currency code" placeholder="USD" />
          )}
          <Field path={[...path, 'decimals']} label="Decimals" placeholder="Automatic" />
          {format.type === 'number' && (
            <>
              <Field path={[...path, 'prefix']} label="Text before" />
              <Field path={[...path, 'suffix']} label="Text after" />
            </>
          )}
          {format.type !== 'percent' && (
            <Field path={[...path, 'compact']} label="Shorten" description="Such as 12K" fallback={false} />
          )}
        </SimpleGrid>
      )}
    </>
  );
}
