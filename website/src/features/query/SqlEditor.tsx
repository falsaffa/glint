import type { Completion } from '@codemirror/autocomplete';
import { sql, type SQLNamespace } from '@codemirror/lang-sql';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useMemo } from 'react';

import { CodeEditor, type TextSpan } from '../../components/CodeEditor';
import { formatSql, type Dialect } from './dialects';
import type { SchemaTable } from './schemaSlice';

interface Props {
  value: string;
  tables: SchemaTable[];
  /** The connection's SQL, for highlighting, suggestions, and formatting. */
  dialect: Dialect;
  onChange: (value: string) => void;
  onRun: () => void;
  /** Parts of the SQL to point out. */
  highlighted?: TextSpan[] | null;
  /** Shows the SQL without letting it change, such as for someone who can't query its database. */
  readOnly?: boolean;
}

/** The tables and columns to suggest, by schema. */
export function suggestions(tables: SchemaTable[], dialect: Dialect): SQLNamespace {
  const schema: Record<string, Record<string, (string | Completion)[]>> = {};
  for (const table of tables) {
    (schema[table.schema] ??= {})[table.name] = table.columns.map(({ name }) =>
      dialect.hasRecords && name.includes('.') ? { label: name, type: 'property' } : name,
    );
  }
  return schema;
}

function language(tables: SchemaTable[], dialect: Dialect) {
  return [
    sql({
      dialect: dialect.editor,
      schema: suggestions(tables, dialect),
      defaultSchema: dialect.defaultSchema,
      keywordCompletion: dialect.word,
    }),
    // Ahead of the editor's own keys, as the browser may use this one too.
    Prec.highest(keymap.of([{ key: 'Mod-Shift-f', run: (view) => format(view, dialect) }])),
  ];
}

/** Formats all the SQL as one change, so one undo puts it back. */
function format(view: EditorView, dialect: Dialect) {
  const current = view.state.doc.toString();
  const formatted = formatSql(current, dialect);
  if (formatted !== null && formatted !== current) {
    view.dispatch({ changes: { from: 0, to: current.length, insert: formatted }, userEvent: 'input.format' });
  }
  // Handled either way, so the browser doesn't act on the keys.
  return true;
}

/** A SQL editor that suggests the connection's tables and columns. ⌘ or Ctrl + Shift + F formats it. */
export function SqlEditor({ value, tables, dialect, onChange, onRun, highlighted, readOnly = false }: Props) {
  const extensions = useMemo(
    () => [language(tables, dialect), readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []],
    [tables, dialect, readOnly],
  );
  return (
    <CodeEditor
      label="SQL"
      height="100%"
      value={value}
      onChange={onChange}
      onSubmit={onRun}
      extensions={extensions}
      highlighted={highlighted}
      underHeader
    />
  );
}
