import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';

import { figureId, type Block, type ChartFigure, type DocumentChart, type RowBlock } from '../documentSlice';
import { textExtensions } from './extensions';
import { LinkNode, linkNode, RowNode, rowNode } from './nodes';
import {
  addBeside,
  canGoBesideAbove,
  changeChart,
  changeRow,
  chartCount,
  duplicateBlock,
  duplicateFigure,
  emptyLineAt,
  figureBesideAbove,
  figureToOwnRow,
  figureToRowAt,
  insertBlock,
  moveBlock,
  moveFigure,
  removeBlock,
  removeFigure,
  rowPos,
  selectedBlock,
  writeAtEnd,
} from './operations';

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
  caption: '',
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

test('a block put just above another gets a line to type on, so the next one goes below it and the other stays', () => {
  editorWith(line('Start'), block(card('below')), line());
  editor.commands.setTextSelection(1 + 'Start'.length);
  insertBlock(editor, card('a'));
  expect(outline()).toEqual(['Start', '[a]', '', '[below]', '']);
  expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
  insertBlock(editor, card('b'));
  editor.commands.insertContent('typed');
  expect(outline()).toEqual(['Start', '[a]', '[b]', 'typed', '[below]', '']);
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

const chart = (id: string, pending = false): DocumentChart => ({
  id,
  title: `Chart ${id}`,
  description: '',
  caption: '',
  connectionId: null,
  sql: '',
  config: '',
  filters: [],
  fixedValues: [],
  ...(pending ? { pending } : {}),
});
const row = (id: string, ...charts: string[]): RowBlock => ({
  kind: 'row',
  id,
  height: 440,
  split: 4,
  wide: false,
  figures: charts.map((c) => ({ kind: 'chart', chart: chart(c) })),
});
const rowContent = (r: RowBlock): JSONContent => ({ type: rowNode, attrs: { block: r } });

/** The rows in short: each by its charts, and text as itself, without the empty line kept at the end. */
const rows = () =>
  (editor.getJSON().content ?? [])
    .map((n) =>
      n.type === rowNode
        ? (n.attrs!.block as RowBlock).figures.map(figureId).join('+')
        : ((n.content?.[0] as { text?: string } | undefined)?.text ?? ''),
    )
    .filter(Boolean);
const rowOf = (n: number) => editor.state.doc.child(n).attrs.block as RowBlock;

test('a chart goes beside the one in a row, half and half, and not into a full row', () => {
  editorWith(rowContent(row('r', 'a')), rowContent(row('s', 'b', 'c')));
  addBeside(editor, startOf(0), chart('x'));
  addBeside(editor, startOf(1), chart('y'));
  expect(rows()).toEqual(['a+x', 'b+c']);
  expect(rowOf(0).split).toBe(6);
  addBeside(editor, startOf(0), chart('z'), 'left');
  expect(rows()).toEqual(['a+x', 'b+c']);
});

test('a figure goes to a row of its own: the left one above, the right one below', () => {
  editorWith(rowContent(row('r', 'a', 'b')));
  figureToOwnRow(editor, 0, 1);
  expect(rows()).toEqual(['a', 'b']);
  expect(rowOf(0).id).toBe('r');
  expect(rowOf(1).height).toBe(440);
  editor.commands.undo();
  expect(rows()).toEqual(['a+b']);
  figureToOwnRow(editor, 0, 0);
  expect(rows()).toEqual(['a', 'b']);
  expect(rowOf(1).id).toBe('r');
});

test('a figure goes beside the one above, if that row has room, and its own row goes if it was alone', () => {
  editorWith(rowContent(row('r', 'a')), rowContent(row('s', 'b', 'c')), line('Text'), rowContent(row('t', 'd')));
  expect(canGoBesideAbove(editor, startOf(0))).toBe(false);
  expect(canGoBesideAbove(editor, startOf(1))).toBe(true);
  expect(canGoBesideAbove(editor, startOf(3))).toBe(false);
  figureBesideAbove(editor, startOf(1), 1);
  expect(rows()).toEqual(['a+c', 'b', 'Text', 'd']);
  expect(canGoBesideAbove(editor, startOf(1))).toBe(false);
  editor.commands.undo();
  editorWith(rowContent(row('r', 'a')), rowContent(row('s', 'b')));
  figureBesideAbove(editor, startOf(1), 0);
  expect(rows()).toEqual(['a+b']);
});

test('a dragged figure lands beside another, or swaps in its own row, in one step', () => {
  editorWith(rowContent(row('r', 'a')), line('Text'), rowContent(row('s', 'b', 'c')));
  moveFigure(editor, { pos: startOf(2), index: 0 }, { pos: startOf(0), side: 'left' });
  expect(rows()).toEqual(['b+a', 'Text', 'c']);
  editor.commands.undo();
  expect(rows()).toEqual(['a', 'Text', 'b+c']);
  // Not into a full row.
  moveFigure(editor, { pos: startOf(0), index: 0 }, { pos: startOf(2), side: 'right' });
  expect(rows()).toEqual(['a', 'Text', 'b+c']);
  // Downwards, from a row it empties.
  editorWith(rowContent(row('r', 'a')), rowContent(row('s', 'b')));
  moveFigure(editor, { pos: startOf(0), index: 0 }, { pos: startOf(1), side: 'right' });
  expect(rows()).toEqual(['b+a']);
  expect(rowPos(editor, 's')).toBe(0);
  expect(rowPos(editor, 'r')).toBeNull();
  // Swapping keeps each one's width.
  editorWith(rowContent(row('r', 'a', 'b')));
  moveFigure(editor, { pos: 0, index: 0 }, { pos: 0, side: 'right' });
  expect(rows()).toEqual(['b+a']);
  expect(rowOf(0).split).toBe(8);
});

test('removing a figure keeps its row for the other one, and the last one takes its row', () => {
  editorWith(rowContent(row('r', 'a', 'b')), line('Text'));
  removeFigure(editor, 0, 0);
  expect(rows()).toEqual(['b', 'Text']);
  removeFigure(editor, 0, 0);
  expect(rows()).toEqual(['Text']);
});

test('a caption is changed in its chart, and charts being made aren\'t counted', () => {
  editorWith(rowContent(row('r', 'a', 'b')), rowContent({ ...row('s'), figures: [{ kind: 'chart', chart: chart('p', true) }] }));
  changeChart(editor, 0, 'b', { caption: 'Most came from *Leeds*.' });
  expect((rowOf(0).figures[1] as ChartFigure).chart.caption).toBe('Most came from *Leeds*.');
  expect((rowOf(0).figures[0] as ChartFigure).chart.caption).toBe('');
  expect(chartCount(editor)).toBe(2);
});

test('a caption typed in goes back in one undo, and each change to the split in one each', () => {
  editorWith(rowContent(row('r', 'a', 'b')));
  changeChart(editor, 0, 'a', { caption: 'M' });
  changeChart(editor, 0, 'a', { caption: 'Mo' });
  changeChart(editor, 0, 'a', { caption: 'Most' });
  editor.commands.undo();
  expect((rowOf(0).figures[0] as ChartFigure).chart.caption).toBe('');
  changeRow(editor, 0, (r) => ({ ...r, split: 5 }));
  changeRow(editor, 0, (r) => ({ ...r, split: 7 }));
  editor.commands.undo();
  expect(rowOf(0).split).toBe(5);
});

test('a figure dragged between blocks takes a row of its own there, and its row goes with it if it was alone', () => {
  editorWith(rowContent(row('r', 'a', 'b')), line('Text'), rowContent(row('s', 'c')));
  // Out of a row of two, to the end.
  figureToRowAt(editor, { pos: startOf(0), index: 0 }, 3);
  expect(rows()).toEqual(['b', 'Text', 'c', 'a']);
  expect(rowOf(3).height).toBe(440);
  editor.commands.undo();
  expect(rows()).toEqual(['a+b', 'Text', 'c']);
  // Alone, up to the top: the row itself moves.
  figureToRowAt(editor, { pos: startOf(2), index: 0 }, 0);
  expect(rows()).toEqual(['c', 'a+b', 'Text']);
  expect(rowOf(0).id).toBe('s');
  // Alone, down past the text.
  figureToRowAt(editor, { pos: startOf(0), index: 0 }, 3);
  expect(rows()).toEqual(['a+b', 'Text', 'c']);
  expect(rowOf(2).id).toBe('s');
});

test('duplicating a chart puts its copy, with an id of its own, in a row of its own below', () => {
  editorWith(rowContent(row('r', 'a', 'b')), line('Text'));
  duplicateFigure(editor, 0, 1);
  expect(rows()).toHaveLength(3);
  expect(rowOf(1).figures.map((f) => (f as ChartFigure).chart.title)).toEqual(['Chart b']);
  expect((rowOf(1).figures[0] as ChartFigure).chart.id).not.toBe('b');
  expect(rowOf(1).id).not.toBe('r');
});
