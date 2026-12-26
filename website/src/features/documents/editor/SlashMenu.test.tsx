import { MantineProvider } from '@mantine/core';
import { Editor } from '@tiptap/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { textExtensions } from './extensions';
import { matches, SlashMenu, slashKeyDown, slashQuery, type SlashChoice } from './SlashMenu';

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
        query={slashQuery(editor, slash) ?? ''}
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
const options = () => screen.getAllByRole('option').map((o) => o.textContent);
const active = () => screen.getByRole('option', { selected: true }).textContent;

test('what’s typed after the slash is read only while the cursor is just after it on its line', () => {
  const slash = typed('/tab');
  expect(slashQuery(editor, slash)).toBe('tab');
  editor.commands.setTextSelection(slash + 1);
  expect(slashQuery(editor, slash)).toBe('');
  // Before the slash, or on another line, it's over.
  editor.commands.setTextSelection(slash);
  expect(slashQuery(editor, slash)).toBeNull();
  editor.commands.setTextSelection(2);
  expect(slashQuery(editor, slash)).toBeNull();
  // And once the slash has gone.
  editor.commands.setTextSelection(slash + 4);
  editor.commands.deleteRange({ from: slash, to: slash + 1 });
  expect(slashQuery(editor, slash)).toBeNull();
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
  fireEvent.mouseEnter(quote);
  expect(editor.view.dom.getAttribute('aria-activedescendant')).toBe(quote.id);
  expect(editor.view.dom.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
  fireEvent.click(screen.getByRole('option', { name: 'No room' }));
  expect(onChoose).not.toHaveBeenCalled();
  fireEvent.click(quote);
  expect(onChoose).toHaveBeenCalledWith('quote');
});
