import { closeCompletion } from '@codemirror/autocomplete';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { Box, useComputedColorScheme } from '@mantine/core';
import { basicSetup } from 'codemirror';
import { useEffect, useMemo, useRef } from 'react';

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Called for ⌘ or Ctrl + Enter. */
  onSubmit?: () => void;
  /** What the editor is for, read out by screen readers. */
  label: string;
  /** Any CSS height, such as "100%" to fill the parent. */
  height: string;
  /** Adds a language and other features. Keep the same array between renders. */
  extensions: Extension;
}

/** A code editor that matches the app's theme. */
export function CodeEditor({ value, onChange, onSubmit, label, height, extensions }: Props) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const handlers = useRef({ onChange, onSubmit });
  const compartments = useMemo(() => ({ extra: new Compartment(), theme: new Compartment() }), []);
  const dark = useComputedColorScheme('light') === 'dark';

  useEffect(() => {
    handlers.current = { onChange, onSubmit };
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
                run: (view) => {
                  if (!handlers.current.onSubmit) {
                    return false;
                  }
                  closeCompletion(view);
                  handlers.current.onSubmit();
                  return true;
                },
              },
            ]),
          ),
          basicSetup,
          compartments.extra.of([]),
          EditorView.theme({
            '&': { height: '100%', fontSize: '14px' },
            '.cm-scroller': { overflow: 'auto' },
          }),
          compartments.theme.of([]),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label }),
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
  }, [compartments, label]);

  useEffect(() => {
    const editor = view.current!;
    const current = editor.state.doc.toString();
    if (current !== value) {
      editor.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    view.current!.dispatch({ effects: compartments.extra.reconfigure(extensions) });
  }, [compartments, extensions]);

  useEffect(() => {
    view.current!.dispatch({ effects: compartments.theme.reconfigure(dark ? oneDark : []) });
  }, [compartments, dark]);

  return (
    <Box
      ref={parent}
      h={height}
      style={{
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: 'var(--mantine-radius-sm)',
        overflow: 'hidden',
      }}
    />
  );
}
