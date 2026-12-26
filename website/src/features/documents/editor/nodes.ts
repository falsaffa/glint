import { Node } from '@tiptap/core';

import type { Block, Figure } from '../documentSlice';

export const rowNode = 'glintRow';
export const linkNode = 'glintLink';

type Kind = Exclude<Block['kind'], 'text' | 'table'>;

const newId = () => crypto.randomUUID();

/**
 * A block as a copy: the same, with ids of its own, so that two blocks or
 * charts never share one. An image keeps its id, and saving makes it a copy,
 * since the server copies the file in the bucket.
 */
export function freshCopy(block: Block): Block {
  if (block.kind === 'row') {
    return {
      ...block,
      id: newId(),
      figures: block.figures.map((f) => (f.kind === 'chart' ? { ...f, chart: { ...f.chart, id: newId() } } : f)),
    };
  }
  return { ...block, id: newId() };
}

/** What a figure is called, such as in its tools' names. */
export const figureName = (f: Figure) =>
  f.kind === 'chart' ? f.chart.title || 'Untitled chart' : f.image.description || 'Image';

/** What a block is called, such as in its menu or in text copied to another app. */
export function blockName(block: Block): string {
  switch (block.kind) {
    case 'row':
      return block.figures.map(figureName).join(' and ');
    case 'link':
      return block.shown.state === 'open' ? block.shown.name : `Link to a ${block.target}`;
    case 'text':
      return 'Text';
    case 'table':
      return 'Table';
  }
}

/**
 * Blocks copied from this tab, by the token that stands for each in what was
 * copied. Copied HTML never holds a chart's SQL, and a block pasted from
 * anywhere else is left out.
 */
const copied = new Map<string, Block>();

/**
 * A row of figures or a link card: a block of the page that text flows around
 * but never into. The editor draws it with a view of its own.
 */
function blockNode(name: string, kind: Kind) {
  const attribute = `data-glint-${kind}`;
  return Node.create({
    name,
    group: 'block',
    atom: true,
    draggable: true,
    selectable: true,
    addAttributes: () => ({ block: { default: null, rendered: false } }),
    parseHTML: () => [
      {
        tag: `div[${attribute}]`,
        getAttrs: (element) => {
          const block = copied.get(element.getAttribute(attribute) ?? '');
          return block?.kind === kind ? { block: freshCopy(block) } : false;
        },
      },
    ],
    renderHTML: ({ node }) => {
      const block = node.attrs.block as Block;
      const token = newId();
      copied.set(token, block);
      return ['div', { [attribute]: token }, blockName(block)];
    },
  });
}

export const RowNode = blockNode(rowNode, 'row');
export const LinkNode = blockNode(linkNode, 'link');
