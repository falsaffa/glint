import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';

import type { Block, DocumentChart } from '../documentSlice';
import { fromContent, markdownIO, maxTextBlock, toContent } from './blocks';
import { textExtensions } from './extensions';
import { LinkNode, RowNode, rowNode } from './nodes';

const extensions = [...textExtensions, RowNode, LinkNode];
const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));

function editorWith(content?: object | string) {
  const editor = new Editor({ extensions, content });
  editors.push(editor);
  return editor;
}

const chart = (id: string, title: string): DocumentChart => ({
  id,
  title,
  description: '',
  caption: 'Under it',
  connectionId: 'c1',
  sql: 'SELECT secret FROM orders',
  config: '{}',
  filters: [],
  fixedValues: [],
});

const blocks: Block[] = [
  { kind: 'text', id: 't1', markdown: '# Refunds\n\nThey rose **sharply**.' },
  { kind: 'row', id: 'r1', height: 360, split: 6, figures: [{ kind: 'chart', chart: chart('c1', 'By day') }] },
  { kind: 'text', id: 't2', markdown: '- One\n- Two' },
  {
    kind: 'link',
    id: 'l1',
    target: 'dashboard',
    targetId: 'd1',
    shown: {
      state: 'open',
      name: 'Revenue',
      description: '',
      folderName: 'Sales',
      chartType: '',
      config: '',
      filters: [],
      connectionId: null,
    },
    fixedValues: [],
  },
];

test('blocks read into the editor and back are unchanged', () => {
  const io = markdownIO(editorWith());
  const editor = editorWith(toContent(blocks, io));
  expect(fromContent(editor.getJSON(), io, blocks)).toEqual(blocks);
});

test('a new document is one empty line, and saves as nothing', () => {
  const io = markdownIO(editorWith());
  const content = toContent([], io);
  expect(content.content).toEqual([{ type: 'paragraph' }]);
  expect(fromContent(editorWith(content).getJSON(), io, [])).toEqual([]);
});

test('text written around a block becomes text blocks of its own, and empty lines are left out', () => {
  const io = markdownIO(editorWith());
  const editor = editorWith({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Before' }] },
      { type: 'paragraph' },
      { type: rowNode, attrs: { block: blocks[1] } },
      { type: 'paragraph' },
      { type: 'paragraph', content: [{ type: 'text', text: 'After' }] },
      { type: 'paragraph' },
    ],
  });
  const written = fromContent(editor.getJSON(), io, []);
  expect(written.map((b) => (b.kind === 'text' ? b.markdown : b.kind))).toEqual(['Before', 'row', 'After']);
  expect(written[0]!.id).not.toEqual(written[2]!.id);
});

test('text too long for one block is split between its paragraphs', () => {
  const io = markdownIO(editorWith());
  const paragraph = 'Some words to read. '.repeat(100).trim();
  const markdown = Array.from({ length: 30 }, () => paragraph).join('\n\n');
  const written = fromContent(editorWith(toContent([{ kind: 'text', id: 't1', markdown }], io)).getJSON(), io, []);
  expect(written.length).toBeGreaterThan(1);
  for (const block of written) {
    expect(block.kind === 'text' && block.markdown.length).toBeLessThanOrEqual(maxTextBlock);
  }
  expect(written.map((b) => (b.kind === 'text' ? b.markdown : '')).join('\n\n')).toEqual(markdown);
});

test('a copied block holds no SQL, and pastes as a copy with ids of its own', () => {
  const io = markdownIO(editorWith());
  const html = editorWith(toContent(blocks, io)).getHTML();
  expect(html).not.toContain('secret');
  expect(html).toContain('By day');

  const pasted = fromContent(editorWith(html).getJSON(), io, []);
  const row = pasted.find((b) => b.kind === 'row');
  expect(row?.kind === 'row' && row.figures[0]!.chart).toMatchObject({ title: 'By day', sql: 'SELECT secret FROM orders' });
  expect(row?.id).not.toEqual('r1');
  expect(row?.kind === 'row' && row.figures[0]!.chart.id).not.toEqual('c1');
  expect(pasted.find((b) => b.kind === 'link')?.id).not.toEqual('l1');
});

test('a block pasted from anywhere else is only its text', () => {
  const io = markdownIO(editorWith());
  const editor = editorWith('<p>Hello</p><div data-glint-row="made-up">Sales</div><div data-glint-link="other">X</div>');
  expect(fromContent(editor.getJSON(), io, []).map((b) => b.kind === 'text' && b.markdown)).toEqual([
    'Hello\n\nSales\n\nX',
  ]);
});
