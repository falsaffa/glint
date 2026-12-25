import type { Editor, JSONContent } from '@tiptap/core';

import type { Block } from '../documentSlice';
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

/** The document's blocks as the editor's content: text as its own nodes, and each row or link card as one. */
export function toContent(blocks: Block[], { read }: MarkdownIO): JSONContent {
  const content = blocks.flatMap((block): JSONContent[] =>
    block.kind === 'text'
      ? read(block.markdown)
      : [{ type: block.kind === 'row' ? rowNode : linkNode, attrs: { block } }],
  );
  // A new document starts with an empty line, ready to type in.
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
}

const isEmptyLine = (node: JSONContent) => node.type === 'paragraph' && !node.content?.length;

/**
 * The editor's content as the document's blocks. Each run of text between rows
 * and link cards is one text block, unless it's too long for one, and empty
 * text is left out. Text blocks keep the ids they had, in order, so that a
 * document opened and left alone is unchanged.
 */
export function fromContent(doc: JSONContent, { write }: MarkdownIO, before: Block[]): Block[] {
  const textIds = before.filter((b) => b.kind === 'text').map((b) => b.id);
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
    } else {
      run.push(node);
    }
  }
  endRun();
  return blocks;
}
