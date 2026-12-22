import { closeCompletion } from '@codemirror/autocomplete';
import { Compartment, EditorState, Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { Box, useComputedColorScheme } from '@mantine/core';
import { basicSetup } from 'codemirror';
import { useEffect, useMemo, useRef } from 'react';

/** A part of the text to point out, in JavaScript string positions. */
export interface TextSpan {
  from: number;
  to: number;
}

const setHighlights = StateEffect.define<TextSpan[]>();
const highlightMark = Decoration.mark({ class: 'cm-pointed-out' });
const highlights = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    marks = marks.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setHighlights)) {
        const length = tr.state.doc.length;
        marks = Decoration.set(
          effect.value.filter((s) => s.from < s.to && s.to <= length).map((s) => highlightMark.range(s.from, s.to)),
          true,
        );
      }
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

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
  /** Parts of the text to point out, such as the conditions a filter changes. */
  highlighted?: TextSpan[] | null;
  /** Whether it sits under a header that draws its top edge, as one frame. */
  underHeader?: boolean;
}

/** A code editor that matches the app's theme. */
export function CodeEditor({
  value,
  onChange,
  onSubmit,
  label,
  height,
  extensions,
  highlighted,
  underHeader = false,
}: Props) {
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
          highlights,
          EditorView.theme({
            '&': { height: '100%', fontSize: '14px' },
            '.cm-scroller': { overflow: 'auto' },
            '.cm-pointed-out': {
              backgroundColor: 'color-mix(in srgb, var(--mantine-color-yellow-5) 40%, transparent)',
              borderRadius: '2px',
            },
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
    const editor = view.current!;
    const spans = highlighted ?? [];
    const first = spans.find((s) => s.to <= editor.state.doc.length);
    editor.dispatch({
      effects: [setHighlights.of(spans), ...(first ? [EditorView.scrollIntoView(first.from, { y: 'nearest' })] : [])],
    });
  }, [highlighted]);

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
        borderTop: underHeader ? 'none' : undefined,
        borderRadius: underHeader
          ? '0 0 var(--mantine-radius-sm) var(--mantine-radius-sm)'
          : 'var(--mantine-radius-sm)',
        overflow: 'hidden',
      }}
    />
  );
}
