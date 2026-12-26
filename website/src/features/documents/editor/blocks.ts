import type { Editor, JSONContent } from '@tiptap/core';

import type { Block, CellAlign, TableCell } from '../documentSlice';
import { linkNode, rowNode } from './nodes';

/** The most a text block holds, as the server allows. Longer text is split between its paragraphs. */
export const maxTextBlock = 20_000;

/** Reads Markdown into the editor's nodes, and writes them back out. */
export interface MarkdownIO {
  read: (markdown: string) => JSONContent[];
  write: (nodes: JSONContent[]) => string;
}

export function markdownIO(editor: Editor): MarkdownIO {
  const manager = editor.markdown;
  if (!manager) {
    throw new Error('The editor has no Markdown extension.');
  }
  return {
    read: (markdown) => manager.parse(markdown).content ?? [],
    write: (nodes) => manager.serialize({ type: 'doc', content: nodes }),
  };
}

const blockNodes: Record<string, true> = { [rowNode]: true, [linkNode]: true };

type TableBlock = Extract<Block, { kind: 'table' }>;

const aligns: Record<string, CellAlign> = { left: 'left', center: 'center', right: 'right' };

/** A table block as the editor's table: header cells where its header row and column are. */
function tableToNode({ headerRow, headerColumn, rows }: TableBlock, { read }: MarkdownIO): JSONContent {
  return {
    type: 'table',
    content: rows.map((cells, row) => ({
      type: 'tableRow',
      content: cells.map((c, column) => {
        // A cell holds one paragraph: its line, or nothing.
        const line = read(c.markdown).find((node) => node.type === 'paragraph');
        return {
          type: (headerRow && row === 0) || (headerColumn && column === 0) ? 'tableHeader' : 'tableCell',
          attrs: { align: c.align || null },
          content: [line ?? { type: 'paragraph' }],
        };
      }),
    })),
  };
}

/**
 * The editor's table as a table block. A header row is a first row of header
 * cells, and a header column the first cells of the rows below it. A cell that
 * spans more than one column is as many cells, the first with its text, and a
 * short row is filled out with empty cells, so that every row is as long.
 */
function tableFromNode(node: JSONContent, { write }: MarkdownIO, id: string): TableBlock {
  const isHeader = (cell: JSONContent) => cell.type === 'tableHeader';
  const rows = (node.content ?? []).map((row) => row.content ?? []);
  const headerRow = rows.length > 0 && rows[0]!.length > 0 && rows[0]!.every(isHeader);
  const below = headerRow ? rows.slice(1) : rows;
  const headerColumn = below.length > 0 && below.every((cells) => cells.length > 0 && isHeader(cells[0]!));
  const lines = rows.map((cells) =>
    cells.flatMap((cell): TableCell[] => {
      const markdown = write(cell.content ?? []).replace(/\s*\n\s*/g, ' ').trim();
      const align = aligns[String(cell.attrs?.align)] ?? '';
      const span = Math.max(1, Number(cell.attrs?.colspan) || 1);
      return [{ markdown, align }, ...Array.from({ length: span - 1 }, () => ({ markdown: '', align }))];
    }),
  );
  const width = Math.max(1, ...lines.map((cells) => cells.length));
  return {
    kind: 'table',
    id,
    headerRow,
    headerColumn,
    rows: lines.map((cells) => [...cells, ...Array.from({ length: width - cells.length }, () => ({ markdown: '', align: '' as const }))]),
  };
}

/** The document's blocks as the editor's content: text as its own nodes, a table as one, and each row or link card as one. */
export function toContent(blocks: Block[], io: MarkdownIO): JSONContent {
  const content = blocks.flatMap((block): JSONContent[] => {
    switch (block.kind) {
      case 'text':
        return io.read(block.markdown);
      case 'table':
        return [tableToNode(block, io)];
      default:
        return [{ type: block.kind === 'row' ? rowNode : linkNode, attrs: { block } }];
    }
  });
  // A new document starts with an empty line, ready to type in.
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
}

const isEmptyLine = (node: JSONContent) => node.type === 'paragraph' && !node.content?.length;

/**
 * The editor's content as the document's blocks. Each run of text between
 * tables, rows, and link cards is one text block, unless it's too long for
 * one, and empty text is left out. A table in the text, such as one written in
 * Markdown, is a block of its own; one inside a list or a quote stays its
 * Markdown. Text and table blocks keep the ids they had, in order, so that a
 * document opened and left alone is unchanged.
 */
export function fromContent(doc: JSONContent, io: MarkdownIO, before: Block[]): Block[] {
  const { write } = io;
  const textIds = before.filter((b) => b.kind === 'text').map((b) => b.id);
  const tableIds = before.filter((b) => b.kind === 'table').map((b) => b.id);
  const blocks: Block[] = [];
  let run: JSONContent[] = [];

  const add = (nodes: JSONContent[]) => {
    const markdown = write(nodes);
    if (markdown.trim()) {
      blocks.push({ kind: 'text', id: textIds.shift() ?? crypto.randomUUID(), markdown });
    }
  };
  const endRun = () => {
    const nodes = run.filter((node) => !isEmptyLine(node));
    run = [];
    if (nodes.length === 0) {
      return;
    }
    if (write(nodes).length <= maxTextBlock) {
      add(nodes);
      return;
    }
    let piece: JSONContent[] = [];
    for (const node of nodes) {
      if (piece.length > 0 && write([...piece, node]).length > maxTextBlock) {
        add(piece);
        piece = [];
      }
      piece.push(node);
    }
    add(piece);
  };

  for (const node of doc.content ?? []) {
    if (node.type && blockNodes[node.type]) {
      endRun();
      blocks.push(node.attrs?.block as Block);
    } else if (node.type === 'table') {
      endRun();
      blocks.push(tableFromNode(node, io, tableIds.shift() ?? crypto.randomUUID()));
    } else {
      run.push(node);
    }
  }
  endRun();
  return blocks;
}
