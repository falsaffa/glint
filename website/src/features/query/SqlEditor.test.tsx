import { CompletionContext, type CompletionResult, type CompletionSource } from '@codemirror/autocomplete';
import { keywordCompletionSource, schemaCompletionSource } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { formatQuery, languageOf, languages } from './languages';
import type { SchemaTable } from './schemaSlice';
import { SqlEditor, suggestions } from './SqlEditor';

const postgres = languages.postgres;

test('formats Postgres SQL, keeping comments, casts, and the case of keywords', () => {
  const sql = `-- Paid orders by city
select city, sum(total)::numeric(12,2) as revenue from orders where status = 'paid' and created_at >= $$2026-01-01$$ group by 1`;
  expect(formatQuery(sql, postgres)).toBe(`-- Paid orders by city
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
  expect(formatQuery("SELECT 'unfinished", postgres)).toBeNull();
});

function renderEditor(value: string) {
  const onChange = vi.fn();
  render(
    <MantineProvider env="test">
      <SqlEditor value={value} tables={[]} language={postgres} onChange={onChange} onRun={() => {}} />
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
  expect(formatQuery(sql, languages.bigquery)).toBe(`# Visits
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
  const column = (name: string) => ({ name, type: 'STRING', primaryKey: false, comment: '', nullable: true });
  const tables: SchemaTable[] = [
    { id: '1', schema: 'web', name: 'events_*', kind: 'table', foreignKeys: [], comment: '', columns: [column('device.category')] },
    { id: '2', schema: 'web', name: 'Visits', kind: 'table', foreignKeys: [], comment: '', columns: [column('device.category'), column('odd name')] },
  ];
  const { editor } = languages.bigquery;
  const inserted = async (doc: string) => {
    const state = EditorState.create({ doc, extensions: editor.extension });
    const source = schemaCompletionSource({ dialect: editor, schema: suggestions(tables, languages.bigquery) });
    const result = (await source(new CompletionContext(state, doc.length, true))) as CompletionResult | null;
    return result?.options.map((option) => option.apply ?? option.label);
  };
  expect(await inserted('SELECT 1 FROM web.')).toEqual(['`events_*`', 'Visits']);
  expect(await inserted('SELECT 1 FROM web.Visits WHERE web.Visits.')).toEqual(['device.category', '`odd name`']);
});

test('formats ClickHouse’s SQL', () => {
  const sql = "select toStartOfMonth(at) as month, sumIf(total, status = 'paid') from orders final prewhere at >= today() - 30 group by month with totals settings max_threads = 1";
  const formatted = formatQuery(sql, languages.clickhouse)!;
  expect(formatted.split('\n').length).toBeGreaterThan(8);
  // ClickHouse allows a space before a function's parentheses.
  expect(formatted.replace(/\s+/g, '')).toBe(sql.replace(/\s+/g, ''));
});

test('suggests ClickHouse’s tables and functions as it needs them written', async () => {
  const column = (name: string) => ({ name, type: 'String', primaryKey: false, comment: '', nullable: true });
  const tables: SchemaTable[] = [
    { id: '1', schema: 'shop', name: 'orders', kind: 'table', foreignKeys: [], comment: '', columns: [column('eventDate'), column('items.price')] },
    { id: '2', schema: 'web', name: 'visits', kind: 'table', foreignKeys: [], comment: '', columns: [] },
  ];
  const language = languageOf({ kind: 'clickhouse', database: 'shop' });
  const { editor } = languages.clickhouse;
  const offered = async (source: CompletionSource, doc: string) => {
    const context = new CompletionContext(EditorState.create({ doc, extensions: editor.extension }), doc.length, true);
    const result = (await source(context)) as CompletionResult | null;
    return result?.options.map((option) => option.apply ?? option.label) ?? [];
  };
  const fromSchema = schemaCompletionSource({ dialect: editor, schema: suggestions(tables, language), defaultSchema: language.defaultSchema });
  // The connection's own database needs no name, and another does.
  expect(await offered(fromSchema, 'SELECT 1 FROM ')).toEqual(expect.arrayContaining(['orders', 'web']));
  expect(await offered(fromSchema, 'SELECT 1 FROM orders WHERE orders.')).toEqual(['eventDate', '`items.price`']);
  const words = await offered(keywordCompletionSource(editor, false, language.completion), 'SELECT toS');
  expect(words).toEqual(expect.arrayContaining(['toStartOfMonth', 'LowCardinality', 'prewhere', 'sumIf']));
  expect(words).not.toContain('tostartofmonth');
});
