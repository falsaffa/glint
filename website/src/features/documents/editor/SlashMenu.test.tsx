import { MantineProvider } from '@mantine/core';
import { Editor, Extension } from '@tiptap/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { textExtensions } from './extensions';
import {
  closeSlash,
  matches,
  SlashMenu,
  slashKey,
  slashKeyDown,
  slashPlugin,
  slashQuery,
  type SlashChoice,
} from './SlashMenu';

let editor: Editor;
afterEach(() => editor.destroy());

const choices: SlashChoice[] = [
  { id: 'table', label: 'Table', group: 'Text', words: 'grid rows columns' },
  { id: 'quote', label: 'Quote', group: 'Text', words: 'blockquote' },
  { id: 'code-block', label: 'Code block', group: 'Text' },
  { id: 'new-chart', label: 'New chart', group: 'Chart' },
  { id: 'full', label: 'Copy a saved chart…', group: 'Chart', disabledReason: 'No room' },
  { id: 'link', label: 'Link to a chart, dashboard, or document…', group: 'Link' },
];

/** An editor with a line that says text, the cursor at its end. */
function typed(text: string) {
  editor = new Editor({ extensions: textExtensions, content: `<p>Before</p><p>${text}</p>` });
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  // Where the slash is: after the first line, and the second's start.
  return 'Before'.length + 3;
}

function shown(slash: number, onChoose = vi.fn(), onClose = vi.fn()) {
  const view = () => (
    <MantineProvider env="test">
      <SlashMenu
        editor={editor}
        slash={slash}
        query={slashQuery(editor.state, slash) ?? ''}
        choices={choices}
        onChoose={onChoose}
        top={0}
        left={0}
        onClose={onClose}
      />
    </MantineProvider>
  );
  const { rerender } = render(view());
  return { onChoose, onClose, again: () => rerender(view()) };
}

function press(key: string) {
  let taken = false;
  act(() => {
    taken = slashKeyDown(editor, new KeyboardEvent('keydown', { key }));
  });
  return taken;
}
/** Each choice's words, without the Enter key shown beside the active one. */
const words = (option: HTMLElement) => option.querySelector('p')!.textContent;
const options = () => screen.getAllByRole('option').map(words);
const active = () => words(screen.getByRole('option', { selected: true }));

test('what’s typed after the slash is read only while the cursor is just after it on its line', () => {
  const slash = typed('/tab');
  expect(slashQuery(editor.state, slash)).toBe('tab');
  editor.commands.setTextSelection(slash + 1);
  expect(slashQuery(editor.state, slash)).toBe('');
  // Before the slash, or on another line, it's over.
  editor.commands.setTextSelection(slash);
  expect(slashQuery(editor.state, slash)).toBeNull();
  editor.commands.setTextSelection(2);
  expect(slashQuery(editor.state, slash)).toBeNull();
  // And once the slash has gone.
  editor.commands.setTextSelection(slash + 4);
  editor.commands.deleteRange({ from: slash, to: slash + 1 });
  expect(slashQuery(editor.state, slash)).toBeNull();
});

test('each word typed starts a word of the choice, its group’s, or one it’s also found by', () => {
  const [table, quote, , , , link] = choices;
  expect(matches(table!, '')).toBe(true);
  expect(matches(table!, 'TA')).toBe(true);
  expect(matches(table!, 'grid')).toBe(true);
  expect(matches(table!, 'text tab')).toBe(true);
  expect(matches(table!, 'able')).toBe(false);
  expect(matches(quote!, 'block')).toBe(true);
  expect(matches(link!, 'dash')).toBe(true);
});

test('typing after the slash narrows the menu, the arrows move through it, and Enter chooses', () => {
  const slash = typed('/');
  const { onChoose, again } = shown(slash);
  expect(options()).toHaveLength(choices.length);
  expect(active()).toBe('Table');
  // The one Enter puts in shows the key, and only it.
  expect(screen.getAllByText('↵')).toHaveLength(1);
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('↵');
  // Down past the one that can't be chosen, and round to the top.
  press('ArrowDown');
  press('ArrowDown');
  press('ArrowDown');
  expect(active()).toBe('New chart');
  press('ArrowDown');
  expect(active()).toBe('Link to a chart, dashboard, or document…');
  press('ArrowDown');
  expect(active()).toBe('Table');
  press('ArrowUp');
  expect(active()).toBe('Link to a chart, dashboard, or document…');

  act(() => editor.commands.insertContent('cod'));
  again();
  expect(options()).toEqual(['Code block']);
  // A new letter starts again at the top.
  expect(active()).toBe('Code block');

  expect(press('Enter')).toBe(true);
  expect(onChoose).toHaveBeenCalledWith('code-block');
  // What was typed has gone, the slash too.
  expect(editor.state.doc.lastChild?.textContent).toBe('');
});

test('with nothing to choose, Enter is the editor’s, and Escape closes the menu', () => {
  const slash = typed('/zzz');
  const { onChoose, onClose } = shown(slash);
  expect(screen.queryAllByRole('option')).toHaveLength(0);
  screen.getByText('Nothing to insert is called “zzz”');
  expect(press('Enter')).toBe(false);
  expect(press('ArrowDown')).toBe(false);
  expect(onChoose).not.toHaveBeenCalled();
  expect(press('Escape')).toBe(true);
  expect(onClose).toHaveBeenCalled();
  // What was typed stays.
  expect(editor.state.doc.lastChild?.textContent).toBe('/zzz');
});

test('a click chooses, and the text says which is active', () => {
  const slash = typed('/');
  const { onChoose } = shown(slash);
  const quote = screen.getByRole('option', { name: 'Quote' });
  // Moving the pointer over a choice makes it the one Enter puts in.
  fireEvent.mouseMove(quote);
  expect(quote.getAttribute('aria-selected')).toBe('true');
  expect(editor.view.dom.getAttribute('aria-activedescendant')).toBe(quote.id);
  expect(editor.view.dom.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
  fireEvent.click(screen.getByRole('option', { name: 'No room' }));
  expect(onChoose).not.toHaveBeenCalled();
  fireEvent.click(quote);
  expect(onChoose).toHaveBeenCalledWith('quote');
});

test('a slash on an empty line opens the menu as it goes in, which stays open while what follows it is typed', () => {
  const Slash = Extension.create({ addProseMirrorPlugins: () => [slashPlugin(() => editor)] });
  editor = new Editor({ extensions: [...textExtensions, Slash], content: '<p>Before</p><p></p>' });
  const open = () => slashKey.getState(editor.state);
  /** Types as the keyboard does, through the editor's own handling first. */
  const type = (text: string) => {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp('handleTextInput', (f) =>
      f(editor.view, from, to, text, () => editor.state.tr.insertText(text, from, to)),
    );
    if (!handled) {
      editor.view.dispatch(editor.state.tr.insertText(text, from, to));
    }
  };

  // Not in the middle of a line.
  editor.commands.setTextSelection(4);
  type('/');
  expect(open()).toBeNull();
  editor.commands.deleteRange({ from: 4, to: 5 });

  const line = editor.state.doc.content.size - 1;
  editor.commands.setTextSelection(line);
  type('/');
  expect(open()).toBe(line);
  type('ta');
  expect(slashQuery(editor.state, open()!)).toBe('ta');
  // Text written above moves it along.
  editor.view.dispatch(editor.state.tr.insertText('Just ', 1));
  expect(open()).toBe(line + 5);
  // Escape's way of closing it leaves what was typed.
  closeSlash(editor);
  expect(open()).toBeNull();
  expect(editor.state.doc.lastChild?.textContent).toBe('/ta');

  // Leaving it closes it too.
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  editor.commands.deleteRange({ from: line + 5, to: line + 8 });
  type('/');
  expect(open()).not.toBeNull();
  editor.commands.setTextSelection(2);
  expect(open()).toBeNull();
});
