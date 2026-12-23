import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { schemaCompletionSource } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { dialects, formatSql } from './dialects';
import type { SchemaTable } from './schemaSlice';
import { SqlEditor, suggestions } from './SqlEditor';

const postgres = dialects.postgres;

test('formats Postgres SQL, keeping comments, casts, and the case of keywords', () => {
  const sql = `-- Paid orders by city
select city, sum(total)::numeric(12,2) as revenue from orders where status = 'paid' and created_at >= $$2026-01-01$$ group by 1`;
  expect(formatSql(sql, postgres)).toBe(`-- Paid orders by city
select
  city,
  sum(total)::numeric(12, 2) as revenue
from
  orders
where
  status = 'paid'
  and created_at >= $$2026-01-01$$
group by
  1`);
});

test('leaves SQL it can’t read alone', () => {
  expect(formatSql("SELECT 'unfinished", postgres)).toBeNull();
});

function renderEditor(value: string) {
  const onChange = vi.fn();
  render(
    <MantineProvider env="test">
      <SqlEditor value={value} tables={[]} dialect={postgres} onChange={onChange} onRun={() => {}} />
    </MantineProvider>,
  );
  // jsdom has no Mac keyboard, so the editor's ⌘ is Ctrl here.
  const pressFormat = () => {
    // Loading the SQL counts as a change, so only those after the keys count.
    onChange.mockClear();
    fireEvent.keyDown(screen.getByLabelText('SQL'), {
      key: 'F',
      code: 'KeyF',
      keyCode: 70,
      ctrlKey: true,
      shiftKey: true,
    });
  };
  return { onChange, pressFormat };
}

test('Ctrl or ⌘ + Shift + F formats the SQL', () => {
  const { onChange, pressFormat } = renderEditor('SELECT a, b FROM t');
  pressFormat();
  expect(onChange).toHaveBeenLastCalledWith('SELECT\n  a,\n  b\nFROM\n  t');
});

test('SQL that can’t be formatted stays as it is', () => {
  const { onChange, pressFormat } = renderEditor("SELECT 'unfinished");
  pressFormat();
  expect(onChange).not.toHaveBeenCalled();
});

test('formats GoogleSQL, keeping backticks and its own comments', () => {
  const sql = "# Visits\nselect device.category, count(*) as n from `my-shop.web.events_*` where day >= date_sub(current_date(), interval 7 day) group by 1";
  expect(formatSql(sql, dialects.bigquery)).toBe(`# Visits
select
  device.category,
  count(*) as n
from
  \`my-shop.web.events_*\`
where
  day >= date_sub(current_date(), interval 7 day)
group by
  1`);
});

test('suggests BigQuery names in backticks where they’re needed, but not fields of a record', async () => {
  const column = (name: string) => ({ name, type: 'STRING', primaryKey: false, comment: '', references: null });
  const tables: SchemaTable[] = [
    { id: '1', schema: 'web', name: 'events_*', kind: 'table', comment: '', columns: [column('device.category')] },
    { id: '2', schema: 'web', name: 'Visits', kind: 'table', comment: '', columns: [column('device.category'), column('odd name')] },
  ];
  const { editor } = dialects.bigquery;
  const inserted = async (doc: string) => {
    const state = EditorState.create({ doc, extensions: editor.extension });
    const source = schemaCompletionSource({ dialect: editor, schema: suggestions(tables, dialects.bigquery) });
    const result = (await source(new CompletionContext(state, doc.length, true))) as CompletionResult | null;
    return result?.options.map((option) => option.apply ?? option.label);
  };
  expect(await inserted('SELECT 1 FROM web.')).toEqual(['`events_*`', 'Visits']);
  expect(await inserted('SELECT 1 FROM web.Visits WHERE web.Visits.')).toEqual(['device.category', '`odd name`']);
});
