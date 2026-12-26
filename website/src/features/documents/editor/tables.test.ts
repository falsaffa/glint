import { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { afterEach, expect, test } from 'vitest';

import type { Block } from '../documentSlice';
import { fromContent, markdownIO, toContent } from './blocks';
import { textExtensions } from './extensions';
import { alignCells, cellAlign, tableHeaders } from './tables';

let editor: Editor;
afterEach(() => editor.destroy());

const cells = (...rows: string[][]) => rows.map((r) => r.map((markdown) => ({ markdown, align: '' as const })));

function editorWithTable(headerRow: boolean, headerColumn: boolean) {
  const block: Block = {
    kind: 'table',
    id: 't',
    headerRow,
    headerColumn,
    rows: cells(['City', 'Sales', 'Note'], ['York', '12', 'wet'], ['Leeds', '9', 'dry']),
  };
  editor = new Editor({ extensions: textExtensions });
  editor.commands.setContent(toContent([block], markdownIO(editor)));
}

/** Where a cell's text starts. */
function at(text: string) {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text === text) {
      found = pos;
    }
  });
  expect(found).toBeGreaterThan(-1);
  return found;
}

/** The table as blocks.ts reads it back. */
function table() {
  const [block] = fromContent(editor.getJSON(), markdownIO(editor), []);
  if (block?.kind !== 'table') {
    throw new Error(`not a table: ${block?.kind}`);
  }
  return block;
}

const aligns = () => table().rows.map((r) => r.map((c) => c.align || '-').join(' '));

test('the header row and column are read, and switched on and off together or alone', () => {
  editorWithTable(true, false);
  editor.commands.setTextSelection(at('12'));
  expect(tableHeaders(editor)).toEqual({ headerRow: true, headerColumn: false });

  editor.commands.toggleHeaderColumn();
  expect(tableHeaders(editor)).toEqual({ headerRow: true, headerColumn: true });
  expect(table()).toMatchObject({ headerRow: true, headerColumn: true });

  editor.commands.toggleHeaderRow();
  expect(tableHeaders(editor)).toEqual({ headerRow: false, headerColumn: true });

  editor.commands.toggleHeaderColumn();
  expect(tableHeaders(editor)).toEqual({ headerRow: false, headerColumn: false });
  expect(table()).toMatchObject({ headerRow: false, headerColumn: false });

  // Outside a table, there are none to say.
  editor.commands.setContent('<p>Text</p>');
  expect(tableHeaders(editor)).toBeNull();
});

test('a cell, its column, or its row lines up left, center, or right, and back as the language has it', () => {
  editorWithTable(true, true);
  editor.commands.setTextSelection(at('12'));
  expect(alignCells(editor, 'column', 'right')).toBe(true);
  expect(aligns()).toEqual(['- right -', '- right -', '- right -']);
  expect(cellAlign(editor)).toBe('right');

  editor.commands.setTextSelection(at('Leeds'));
  alignCells(editor, 'row', 'center');
  expect(aligns()).toEqual(['- right -', '- right -', 'center center center']);

  editor.commands.setTextSelection(at('wet'));
  alignCells(editor, 'cells', 'left');
  expect(aligns()).toEqual(['- right -', '- right left', 'center center center']);
  expect(cellAlign(editor)).toBe('left');

  editor.commands.setTextSelection(at('9'));
  alignCells(editor, 'cells', '');
  expect(aligns()).toEqual(['- right -', '- right left', 'center - center']);
  expect(cellAlign(editor)).toBe('');
});

test('cells selected together line up together', () => {
  editorWithTable(true, false);
  // Each cell starts two before its text, outside its line.
  const cell = (text: string) => editor.state.doc.resolve(at(text) - 2);
  editor.view.dispatch(editor.state.tr.setSelection(new CellSelection(cell('City'), cell('12'))));
  alignCells(editor, 'cells', 'right');
  expect(aligns()).toEqual(['right right -', 'right right -', '- - -']);
});

test('outside a table nothing lines up', () => {
  editor = new Editor({ extensions: textExtensions, content: '<p>Text</p>' });
  expect(alignCells(editor, 'column', 'right')).toBe(false);
  expect(cellAlign(editor)).toBe('');
});
