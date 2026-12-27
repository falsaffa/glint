import type { Completion } from '@codemirror/autocomplete';
import { json, jsonLanguage } from '@codemirror/lang-json';
import { sql, type SQLNamespace } from '@codemirror/lang-sql';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useMemo } from 'react';

import { CodeEditor, type Selection, type TextSpan } from '../../components/CodeEditor';
import { formatQuery, type Language } from './languages';
import { pipelineCompletions } from './pipeline';
import type { SchemaTable } from './schemaSlice';

interface Props {
  value: string;
  tables: SchemaTable[];
  /** The connection's SQL, for highlighting, suggestions, and formatting. */
  language: Language;
  onChange: (value: string) => void;
  onRun: () => void;
  /** Parts of the SQL to point out. */
  highlighted?: TextSpan[] | null;
  /** Parts to show faintly, such as steps after the one the results stop at. */
  dimmed?: TextSpan[] | null;
  /** Text to select, such as a step clicked above it. */
  selection?: Selection | null;
  /** Shows the SQL without letting it change, such as for someone who can't query its database. */
  readOnly?: boolean;
}

/** The tables and columns to suggest, by schema. */
export function suggestions(tables: SchemaTable[], language: Language): SQLNamespace {
  const schema: Record<string, Record<string, (string | Completion)[]>> = {};
  for (const table of tables) {
    (schema[table.schema] ??= {})[table.name] = table.columns.map(({ name }) =>
      language.hasRecords && name.includes('.') ? { label: name, type: 'property' } : name,
    );
  }
  return schema;
}

function languageExtensions(tables: SchemaTable[], language: Language) {
  return [
    language.editor
      ? sql({
          dialect: language.editor,
          schema: suggestions(tables, language),
          defaultSchema: language.defaultSchema,
          keywordCompletion: language.completion,
        })
      : [json(), jsonLanguage.data.of({ autocomplete: pipelineCompletions(tables) })],
    // Ahead of the editor's own keys, as the browser may use this one too.
    Prec.highest(keymap.of([{ key: 'Mod-Shift-f', run: (view) => format(view, language) }])),
  ];
}

/** Formats all the SQL as one change, so one undo puts it back. */
function format(view: EditorView, language: Language) {
  const current = view.state.doc.toString();
  const formatted = formatQuery(current, language);
  if (formatted !== null && formatted !== current) {
    view.dispatch({ changes: { from: 0, to: current.length, insert: formatted }, userEvent: 'input.format' });
  }
  // Handled either way, so the browser doesn't act on the keys.
  return true;
}

/** A SQL editor that suggests the connection's tables and columns. ⌘ or Ctrl + Shift + F formats it. */
export function SqlEditor({
  value,
  tables,
  language,
  onChange,
  onRun,
  highlighted,
  dimmed,
  selection,
  readOnly = false,
}: Props) {
  const extensions = useMemo(
    () => [languageExtensions(tables, language), readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []],
    [tables, language, readOnly],
  );
  return (
    <CodeEditor
      label={language.label}
      height="100%"
      value={value}
      onChange={onChange}
      onSubmit={onRun}
      extensions={extensions}
      highlighted={highlighted}
      dimmed={dimmed}
      selection={selection}
      underHeader
    />
  );
}
