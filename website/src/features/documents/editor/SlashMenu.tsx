import { Group, Kbd, Paper, Stack, Text, UnstyledButton } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Fragment, useEffect, useId, useLayoutEffect, useState } from 'react';

/** Something the slash menu puts in. */
export interface SlashChoice {
  id: string;
  label: string;
  /** The group it's listed under. */
  group: string;
  /** Other words it's found by, besides its label. */
  words?: string;
  /** Why it can't be chosen now, if it can't. */
  disabledReason?: string;
}

/** Keys the editor hands the slash menu first, while it's open. */
const slashKeys = new WeakMap<Editor, (event: KeyboardEvent) => boolean>();

/** For the editor's keyboard handling: whether the slash menu took the key. */
export const slashKeyDown = (editor: Editor, event: KeyboardEvent) => slashKeys.get(editor)?.(event) ?? false;

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether every word typed starts a word of the choice. */
export function matches(choice: SlashChoice, query: string): boolean {
  const own = wordsOf(`${choice.group} ${choice.label} ${choice.words ?? ''}`);
  return wordsOf(query).every((typed) => own.some((word) => word.startsWith(typed)));
}

/**
 * What was typed after the slash at slash, while the cursor is still on its
 * line just after it, or null once it isn't: the menu then closes.
 */
export function slashQuery(state: EditorState, slash: number): string | null {
  const { selection, doc } = state;
  if (!selection.empty || slash + 1 > doc.content.size) {
    return null;
  }
  const $slash = doc.resolve(slash);
  const { $from } = selection;
  if ($from.pos <= slash || $from.parent !== $slash.parent || doc.textBetween(slash, slash + 1) !== '/') {
    return null;
  }
  return doc.textBetween(slash + 1, $from.pos);
}

/** Where the slash with its menu open is, kept by the editor, so the menu is open as soon as the slash is in. */
export const slashKey = new PluginKey<number | null>('glintSlash');

/**
 * Keeps where the open slash menu's slash is, as the text around it changes,
 * until the cursor leaves what's typed after it, the slash goes, or the menu
 * is closed. A slash typed on an empty line opens it, and the menu gets the
 * keys it needs before the editor does.
 */
export function slashPlugin(editor: () => Editor) {
  return new Plugin<number | null>({
    key: slashKey,
    state: {
      init: () => null,
      apply(tr, value, _before, state) {
        const meta = tr.getMeta(slashKey) as number | null | undefined;
        let slash = meta;
        if (slash === undefined) {
          const mapped = value === null ? null : tr.mapping.mapResult(value, 1);
          slash = mapped && !mapped.deleted ? mapped.pos : null;
        }
        return slash !== null && slashQuery(state, slash) !== null ? slash : null;
      },
    },
    props: {
      handleTextInput: (view, from, to, text) => {
        const $from = view.state.doc.resolve(from);
        const emptyLine =
          $from.depth === 1 && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
        if (text !== '/' || !emptyLine) {
          return false;
        }
        // In the same step as the menu opens, so that what's typed next, Enter too, is the menu's.
        view.dispatch(view.state.tr.insertText('/', from, to).setMeta(slashKey, from));
        return true;
      },
      handleKeyDown: (_view, event) => slashKeyDown(editor(), event),
    },
  });
}

/** Closes the slash menu, leaving what was typed. */
export function closeSlash(editor: Editor) {
  if (slashKey.getState(editor.state) != null) {
    editor.view.dispatch(editor.state.tr.setMeta(slashKey, null));
  }
}

interface Props {
  editor: Editor;
  /** Where the slash is. */
  slash: number;
  query: string;
  choices: SlashChoice[];
  /** Puts in the one chosen, where the slash was, once what was typed is gone. */
  onChoose: (id: string) => void;
  /** Where to show it, under the line, in the page's own coordinates. */
  top: number;
  left: number;
  onClose: () => void;
}

/**
 * The menu a slash opens, under the line it was typed on. What's typed after
 * the slash narrows it, the arrow keys move through it, and Enter puts in the
 * one chosen. The keyboard stays in the text all along.
 */
export function SlashMenu({ editor, slash, query, choices, onChoose, top, left, onClose }: Props) {
  const id = useId();
  const shown = choices.filter((c) => matches(c, query));
  const usable = shown.filter((c) => !c.disabledReason);
  // Each new letter starts again at the top.
  const [moved, setMoved] = useState({ query, at: 0 });
  const active = moved.query === query ? moved.at : 0;
  const setActive = (at: number) => setMoved({ query, at });
  const current = usable[Math.min(active, usable.length - 1)];

  const choose = (choice: SlashChoice) => {
    // What was typed goes, the slash too, and then what was chosen goes in its place.
    editor.chain().focus().deleteRange({ from: slash, to: slash + 1 + query.length }).run();
    onClose();
    onChoose(choice.id);
  };

  const keys = (event: KeyboardEvent) => {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (usable.length === 0) {
          return false;
        }
        setActive((Math.min(active, usable.length - 1) + (event.key === 'ArrowDown' ? 1 : usable.length - 1)) % usable.length);
        return true;
      case 'Enter':
      case 'Tab':
        if (!current) {
          return false;
        }
        choose(current);
        return true;
      case 'Escape':
        onClose();
        return true;
    }
    return false;
  };
  // Again on each render, before the next key can come, so the keys see what's shown now.
  useLayoutEffect(() => {
    slashKeys.set(editor, keys);
    return () => {
      slashKeys.delete(editor);
    };
  });

  // The text says which choice is active, for screen readers.
  const optionId = (choice: SlashChoice) => `${id}-${choice.id}`;
  useEffect(() => {
    const dom = editor.view.dom;
    dom.setAttribute('aria-controls', `${id}-list`);
    if (current) {
      dom.setAttribute('aria-activedescendant', optionId(current));
    } else {
      dom.removeAttribute('aria-activedescendant');
    }
    return () => {
      dom.removeAttribute('aria-controls');
      dom.removeAttribute('aria-activedescendant');
    };
  });

  return (
    <Paper
      shadow="md"
      withBorder
      radius="md"
      p={4}
      pos="absolute"
      top={top}
      left={left}
      w={280}
      style={{ zIndex: 'var(--mantine-z-index-popover)' }}
      // Choosing with the mouse mustn't take the cursor out of the text.
      onMouseDown={(event) => event.preventDefault()}
    >
      <Stack gap={0} role="listbox" id={`${id}-list`} aria-label="Insert">
        {shown.length === 0 && (
          <Text size="sm" c="dimmed" px="sm" py={6}>
            Nothing to insert is called “{query}”
          </Text>
        )}
        {shown.map((choice, i) => (
          <Fragment key={choice.id}>
            {(i === 0 || shown[i - 1]!.group !== choice.group) && (
              <Text size="xs" c="dimmed" fw={500} px="sm" pt={i === 0 ? 4 : 8} pb={2} aria-hidden>
                {choice.group}
              </Text>
            )}
            <UnstyledButton
              id={optionId(choice)}
              role="option"
              aria-selected={choice === current}
              aria-disabled={!!choice.disabledReason || undefined}
              tabIndex={-1}
              px="sm"
              py={6}
              className="glint-slash-option"
              data-active={choice === current || undefined}
              // Only when the pointer moves: the menu opening under a still pointer doesn't choose for the keys.
              onMouseMove={() => !choice.disabledReason && choice !== current && setActive(usable.indexOf(choice))}
              onClick={() => !choice.disabledReason && choose(choice)}
            >
              <Group gap="xs" justify="space-between" wrap="nowrap">
                <Text size="sm" c={choice.disabledReason ? 'dimmed' : undefined}>
                  {choice.disabledReason ?? choice.label}
                </Text>
                {/* What Enter puts in. */}
                {choice === current && (
                  <Kbd size="xs" aria-hidden>
                    ↵
                  </Kbd>
                )}
              </Group>
            </UnstyledButton>
          </Fragment>
        ))}
      </Stack>
    </Paper>
  );
}
