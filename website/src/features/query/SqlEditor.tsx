import { closeCompletion } from '@codemirror/autocomplete';
import { PostgreSQL, sql, type SQLNamespace } from '@codemirror/lang-sql';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { Box, useComputedColorScheme } from '@mantine/core';
import { basicSetup } from 'codemirror';
import { useEffect, useMemo, useRef } from 'react';

import type { SchemaTable } from './schemaSlice';

interface Props {
  value: string;
  tables: SchemaTable[];
  onChange: (value: string) => void;
  onRun: () => void;
}

const layout = EditorView.theme({
  '&': { height: '220px', fontSize: '14px' },
  '.cm-scroller': { overflow: 'auto' },
});

function language(tables: SchemaTable[]) {
  const schema: Record<string, Record<string, string[]>> = {};
  for (const table of tables) {
    (schema[table.schema] ??= {})[table.name] = table.columns.map((column) => column.name);
  }
  return sql({ dialect: PostgreSQL, schema: schema as SQLNamespace, defaultSchema: 'public' });
}

/** A SQL editor that suggests the connection's tables and columns. */
export function SqlEditor({ value, tables, onChange, onRun }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const handlers = useRef({ onChange, onRun });
  const compartments = useMemo(() => ({ language: new Compartment(), theme: new Compartment() }), []);
  const dark = useComputedColorScheme('light') === 'dark';

  useEffect(() => {
    handlers.current = { onChange, onRun };
  });

  useEffect(() => {
    const editor = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        extensions: [
          // Ahead of basicSetup, which uses the same shortcut to add a line.
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: (editor) => {
                  closeCompletion(editor);
                  handlers.current.onRun();
                  return true;
                },
              },
            ]),
          ),
          basicSetup,
          layout,
          compartments.language.of([]),
          compartments.theme.of([]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': 'SQL' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              handlers.current.onChange(update.state.doc.toString());
            }
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [compartments]);

  useEffect(() => {
    const editor = view.current!;
    const current = editor.state.doc.toString();
    if (current !== value) {
      editor.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    view.current!.dispatch({ effects: compartments.language.reconfigure(language(tables)) });
  }, [compartments, tables]);

  useEffect(() => {
    view.current!.dispatch({ effects: compartments.theme.reconfigure(dark ? oneDark : []) });
  }, [compartments, dark]);

  return (
    <Box
      ref={parent}
      style={{
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: 'var(--mantine-radius-sm)',
        overflow: 'hidden',
      }}
    />
  );
}
