import { Editor } from '@tiptap/core';
import { afterEach, expect, test } from 'vitest';

import { figureId, type Block, type ChartFigure, type DocumentChart } from '../documentSlice';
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
  { kind: 'row', id: 'r1', height: 360, split: 6, wide: false, figures: [{ kind: 'chart', chart: chart('c1', 'By day') }] },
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
    caption: 'For **comparison**.',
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
  expect(row?.kind === 'row' && (row.figures[0] as ChartFigure).chart).toMatchObject({ title: 'By day', sql: 'SELECT secret FROM orders' });
  expect(row?.id).not.toEqual('r1');
  expect(row?.kind === 'row' && figureId(row.figures[0]!)).not.toEqual('c1');
  expect(pasted.find((b) => b.kind === 'link')?.id).not.toEqual('l1');
});

test('a block pasted from anywhere else is only its text', () => {
  const io = markdownIO(editorWith());
  const editor = editorWith('<p>Hello</p><div data-glint-row="made-up">Sales</div><div data-glint-link="other">X</div>');
  expect(fromContent(editor.getJSON(), io, []).map((b) => b.kind === 'text' && b.markdown)).toEqual([
    'Hello\n\nSales\n\nX',
  ]);
});

const table = (headerRow: boolean, headerColumn: boolean, rows: string[][]): Block => ({
  kind: 'table',
  id: 'tb1',
  headerRow,
  headerColumn,
  rows: rows.map((cells) =>
    cells.map((c) => {
      const [markdown, align = ''] = c.split('|');
      return { markdown: markdown!, align: align as '' | 'left' | 'center' | 'right' };
    }),
  ),
});

test('a table reads into the editor and back unchanged, with its headers and how each cell lines up', () => {
  const io = markdownIO(editorWith());
  for (const [headerRow, headerColumn] of [
    [true, false],
    [false, true],
    [true, true],
    [false, false],
  ] as const) {
    const before = [
      { kind: 'text' as const, id: 't1', markdown: 'Refunds by city.' },
      table(headerRow, headerColumn, [
        ['City', 'Refunds|right', 'Why|center'],
        ['York', '**12**|right', 'After the [flood](https://example.com)'],
        ['Leeds', '7|right', ''],
      ]),
    ];
    const editor = editorWith(toContent(before, io));
    expect(editor.getHTML()).toContain('glint-table');
    expect(fromContent(editor.getJSON(), io, before)).toEqual(before);
  }
});

test('a table written in Markdown becomes a block of its own, between the text around it', () => {
  const io = markdownIO(editorWith());
  const before: Block[] = [
    { kind: 'text', id: 't1', markdown: 'Before.\n\n| Day | Refunds |\n| :-- | --: |\n| 14 | 40 |\n\nAfter.' },
  ];
  const editor = editorWith(toContent(before, io));
  const after = fromContent(editor.getJSON(), io, before);
  expect(after.map((b) => b.kind)).toEqual(['text', 'table', 'text']);
  expect(after[0]).toEqual({ kind: 'text', id: 't1', markdown: 'Before.' });
  expect(after[1]).toMatchObject({
    kind: 'table',
    headerRow: true,
    headerColumn: false,
    rows: [
      [
        { markdown: 'Day', align: 'left' },
        { markdown: 'Refunds', align: 'right' },
      ],
      [
        { markdown: '14', align: 'left' },
        { markdown: '40', align: 'right' },
      ],
    ],
  });
});

test('a cell spanning columns is as many cells, and a short row is filled out', () => {
  const io = markdownIO(editorWith());
  const editor = editorWith('<table><tr><th colspan="2">Both</th></tr><tr><td>One</td></tr></table>');
  const [block] = fromContent(editor.getJSON(), io, []);
  expect(block).toMatchObject({
    kind: 'table',
    headerRow: true,
    rows: [
      [
        { markdown: 'Both', align: '' },
        { markdown: '', align: '' },
      ],
      [
        { markdown: 'One', align: '' },
        { markdown: '', align: '' },
      ],
    ],
  });
});
