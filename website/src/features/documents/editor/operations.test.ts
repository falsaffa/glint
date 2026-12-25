import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';

import type { Block } from '../documentSlice';
import { textExtensions } from './extensions';
import { LinkNode, linkNode, RowNode } from './nodes';
import { duplicateBlock, emptyLineAt, insertBlock, moveBlock, removeBlock, selectedBlock, writeAtEnd } from './operations';

let editor: Editor;
afterEach(() => editor.destroy());

const card = (id: string): Block => ({
  kind: 'link',
  id,
  target: 'chart',
  targetId: `chart-${id}`,
  shown: {
    state: 'open',
    name: `Card ${id}`,
    description: '',
    folderName: '',
    chartType: '',
    config: '',
    filters: [],
    connectionId: null,
  },
  fixedValues: [],
});

const line = (text?: string): JSONContent =>
  text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' };
const block = (b: Block): JSONContent => ({ type: linkNode, attrs: { block: b } });

function editorWith(...content: JSONContent[]) {
  editor = new Editor({ extensions: [...textExtensions, RowNode, LinkNode], content: { type: 'doc', content } });
  return editor;
}

/** The document in short: text as itself, and each block by its id. */
const outline = () =>
  (editor.getJSON().content ?? []).map((n) => (n.type === linkNode ? `[${(n.attrs!.block as Block).id}]` : (n.content?.[0] as { text?: string } | undefined)?.text ?? ''));

/** Where the nth node at the top starts. */
function startOf(n: number) {
  let pos = 0;
  for (let i = 0; i < n; i++) {
    pos += editor.state.doc.child(i).nodeSize;
  }
  return pos;
}

test('a block put on an empty line takes its place, and the cursor goes after it', () => {
  editorWith(line('Above'), line());
  editor.commands.setTextSelection(startOf(1) + 1);
  expect(emptyLineAt(editor)).toBe(startOf(1));
  insertBlock(editor, card('a'));
  expect(outline()).toEqual(['Above', '[a]', '']);
  expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
});

test('a block put in the middle of text splits it', () => {
  editorWith(line('Before after'));
  editor.commands.setTextSelection(1 + 'Before '.length);
  insertBlock(editor, card('a'));
  expect(outline()).toEqual(['Before ', '[a]', 'after']);
});

test('the slash that opened the Insert menu goes', () => {
  editorWith(line('/'));
  editor.commands.setTextSelection(2);
  expect(emptyLineAt(editor)).toBe(0);
  insertBlock(editor, card('a'), 1);
  expect(outline()).toEqual(['[a]', '']);
});

test('a line with text is no place for the Insert menu', () => {
  editorWith(line('Words'));
  editor.commands.setTextSelection(3);
  expect(emptyLineAt(editor)).toBeNull();
});

test('a block moves up and down past one block at a time, stays selected, and undo takes it back', () => {
  editorWith(line('One'), block(card('a')), line('Two'));
  const at = moveBlock(editor, startOf(1), -1);
  expect(outline()).toEqual(['[a]', 'One', 'Two']);
  expect(selectedBlock(editor)).toBe(at);
  expect(moveBlock(editor, at!, -1)).toBeNull();

  moveBlock(editor, moveBlock(editor, at!, 1)!, 1);
  expect(outline()).toEqual(['One', 'Two', '[a]', '']);
  editor.commands.undo();
  expect(outline()).toEqual(['One', '[a]', 'Two']);
});

test('a duplicate goes below its block with an id of its own, and removing takes a block out', () => {
  editorWith(line('One'), block(card('a')));
  const copy = duplicateBlock(editor, startOf(1))!;
  const [, original, duplicate] = outline();
  expect(original).toBe('[a]');
  expect(duplicate).not.toBe('[a]');
  expect(duplicate).toMatch(/^\[.+\]$/);

  removeBlock(editor, copy);
  removeBlock(editor, startOf(1));
  expect(outline().filter(Boolean)).toEqual(['One']);
});

test('writing at the end goes on an empty last line, adding one only if there is none', () => {
  const cursorIsLast = () =>
    expect(editor.state.selection.$from.pos).toBe(editor.state.doc.content.size - 1);

  editorWith(line('Words'));
  editor.commands.setTextSelection(1);
  writeAtEnd(editor);
  expect(outline()).toEqual(['Words', '']);
  cursorIsLast();

  writeAtEnd(editor);
  expect(outline()).toEqual(['Words', '']);
  cursorIsLast();
  editor.destroy();

  editorWith(line('Words'), block(card('a')));
  writeAtEnd(editor);
  expect(outline()).toEqual(['Words', '[a]', '']);
  cursorIsLast();
});
