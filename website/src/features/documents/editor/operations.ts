import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, TextSelection, type Transaction } from '@tiptap/pm/state';

import {
  isShown,
  splits,
  type Block,
  type DocumentChart,
  type DocumentImage,
  type Figure,
  type LinkBlock,
  type RowBlock,
} from '../documentSlice';
import type { Side } from '../rows';
import { freshCopy, linkNode, rowNode } from './nodes';

/*
 * What can be done to a row or a link card. Each is one step of its own, so
 * that undo takes back only it, however quickly another follows. A block is
 * found by where it starts in the document.
 */

const step = (tr: Transaction) => closeHistory(tr.scrollIntoView());

const nodeFor = (editor: Editor, block: Block) =>
  editor.schema.nodes[block.kind === 'row' ? rowNode : linkNode]!.create({ block });

/** The block that starts at pos, if one does at the top level. */
function blockAt(editor: Editor, pos: number) {
  const { doc } = editor.state;
  const node = doc.nodeAt(pos);
  const $pos = doc.resolve(pos);
  return node && $pos.depth === 0 && (node.type.name === rowNode || node.type.name === linkNode)
    ? { node, index: $pos.index(0) }
    : null;
}

/**
 * Puts a block where the cursor is. On an empty line it takes the line's
 * place; in the middle of text, it splits the text around it. A slash typed to
 * open the Insert menu goes. The cursor ends up after it, ready to type.
 */
export function insertBlock(editor: Editor, block: Block, slash: number | null = null) {
  const { state } = editor;
  let tr = state.tr;
  if (slash !== null && state.doc.textBetween(slash, slash + 1) === '/') {
    tr = tr.delete(slash, slash + 1);
  }
  const { $from } = tr.selection;
  const node = nodeFor(editor, block);
  tr =
    $from.depth === 1 && $from.parent.isTextblock && $from.parent.content.size === 0
      ? tr.replaceWith($from.before(), $from.after(), node)
      : tr.replaceSelectionWith(node);
  let at = 0;
  tr.doc.forEach((child, offset) => {
    if ((child.attrs.block as Block | undefined)?.id === block.id) {
      at = offset;
    }
  });
  const after = at + node.nodeSize;
  // A line after it to type on, unless text follows it already. Without one,
  // the cursor would land on the block below, such as a row, and the next
  // thing typed or put in would take its place. An empty line isn't saved.
  if (after >= tr.doc.content.size || !tr.doc.resolve(after).nodeAfter?.isTextblock) {
    tr = tr.insert(after, editor.schema.nodes.paragraph!.create());
  }
  tr.setSelection(TextSelection.create(tr.doc, after + 1));
  editor.view.dispatch(step(tr));
  editor.commands.focus();
}

/** Moves a block past the one above or below it. Returns where it is now, or null if it can't go further. */
export function moveBlock(editor: Editor, pos: number, by: -1 | 1): number | null {
  const found = blockAt(editor, pos);
  const { doc } = editor.state;
  const other = found && found.index + by;
  if (!found || other === null || other < 0 || other >= doc.childCount) {
    return null;
  }
  const neighbour = doc.child(other);
  const to = by < 0 ? pos - neighbour.nodeSize : pos + neighbour.nodeSize;
  const tr = editor.state.tr.delete(pos, pos + found.node.nodeSize).insert(to, found.node);
  tr.setSelection(NodeSelection.create(tr.doc, to));
  editor.view.dispatch(step(tr));
  return to;
}

/** Puts a copy of a block just below it, with ids of its own. Returns where the copy is. */
export function duplicateBlock(editor: Editor, pos: number): number | null {
  const found = blockAt(editor, pos);
  if (!found) {
    return null;
  }
  const to = pos + found.node.nodeSize;
  const tr = editor.state.tr.insert(to, nodeFor(editor, freshCopy(found.node.attrs.block as Block)));
  tr.setSelection(NodeSelection.create(tr.doc, to));
  editor.view.dispatch(step(tr));
  return to;
}

export function removeBlock(editor: Editor, pos: number) {
  const found = blockAt(editor, pos);
  if (found) {
    editor.view.dispatch(step(editor.state.tr.delete(pos, pos + found.node.nodeSize)));
    editor.commands.focus();
  }
}

/** Where the selected block starts, if a block is selected. */
export function selectedBlock(editor: Editor): number | null {
  const { selection } = editor.state;
  return selection instanceof NodeSelection && blockAt(editor, selection.from) ? selection.from : null;
}

/**
 * The line the cursor is on, if it's empty and among the blocks, where the
 * Insert menu can put something. A line holding only a slash counts, since
 * typing one opens the menu.
 */
export function emptyLineAt(editor: Editor): number | null {
  const { selection } = editor.state;
  const { $from } = selection;
  if (!selection.empty || $from.depth !== 1 || $from.parent.type.name !== 'paragraph') {
    return null;
  }
  const text = $from.parent.textContent;
  return text === '' || text === '/' ? $from.before() : null;
}

/**
 * Puts the cursor on an empty line at the end of the document, as clicking
 * below the last block does, adding the line unless the last one is empty.
 */
export function writeAtEnd(editor: Editor) {
  let tr = editor.state.tr;
  const last = tr.doc.lastChild;
  if (!(last?.type.name === 'paragraph' && last.content.size === 0)) {
    tr = tr.insert(tr.doc.content.size, editor.schema.nodes.paragraph!.create());
  }
  tr.setSelection(TextSelection.atEnd(tr.doc));
  editor.view.dispatch(step(tr));
  // At once, so that what's typed straight after goes there.
  editor.view.focus();
}

/** The row that starts at pos, if one does. */
function rowAt(editor: Editor, pos: number) {
  const found = blockAt(editor, pos);
  return found && found.node.type.name === rowNode ? { ...found, row: found.node.attrs.block as RowBlock } : null;
}

const rowNodeFor = (editor: Editor, row: RowBlock) => editor.schema.nodes[rowNode]!.create({ block: row });

/** Where the row with this id starts, if it's in the document. */
export function rowPos(editor: Editor, rowId: string): number | null {
  let at: number | null = null;
  editor.state.doc.forEach((child, offset) => {
    if (child.type.name === rowNode && (child.attrs.block as RowBlock).id === rowId) {
      at = offset;
    }
  });
  return at;
}

/** The row above the one at pos, if the block above is a row, with where it starts. */
function rowAbove(editor: Editor, pos: number) {
  const found = blockAt(editor, pos);
  if (!found || found.index === 0) {
    return null;
  }
  const above = editor.state.doc.child(found.index - 1);
  return above.type.name === rowNode ? rowAt(editor, pos - above.nodeSize) : null;
}

/** How many charts the document holds, those being made in the chart editor left out. */
export function chartCount(editor: Editor): number {
  let count = 0;
  editor.state.doc.forEach((child) => {
    if (child.type.name === rowNode) {
      count += (child.attrs.block as RowBlock).figures.filter((f) => f.kind === 'chart' && isShown(f)).length;
    }
  });
  return count;
}

/** Changes what the row at pos holds, as one step, bringing it into view, as adding or removing a block does. */
function replaceRow(editor: Editor, pos: number, change: (row: RowBlock) => RowBlock) {
  const found = rowAt(editor, pos);
  if (found) {
    editor.view.dispatch(step(editor.state.tr.setNodeMarkup(pos, undefined, { block: change(found.row) })));
  }
}

/**
 * Changes the row at pos, such as its split or its height, as a step of its
 * own. The page stays where it is: the cursor may be anywhere else. Typing, as
 * in a caption, joins the step before it, as typing text does.
 */
export function changeRow(
  editor: Editor,
  pos: number,
  change: (row: RowBlock) => RowBlock,
  { typing = false }: { typing?: boolean } = {},
) {
  const found = rowAt(editor, pos);
  if (found) {
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, { block: change(found.row) });
    editor.view.dispatch(typing ? tr : closeHistory(tr));
  }
}

/**
 * Changes one chart in the row at pos, such as its caption as it's typed,
 * which groups with the typing around it unless typing is false.
 */
export function changeChart(
  editor: Editor,
  pos: number,
  chartId: string,
  change: Partial<DocumentChart>,
  { typing = true }: { typing?: boolean } = {},
) {
  changeRow(
    editor,
    pos,
    (row) => ({
      ...row,
      figures: row.figures.map((f) =>
        f.kind === 'chart' && f.chart.id === chartId ? { ...f, chart: { ...f.chart, ...change } } : f,
      ),
    }),
    { typing },
  );
}

/**
 * Changes one figure in the row at pos, by its place, such as an image's
 * caption as it's typed, which groups with the typing around it unless
 * typing is false.
 */
export function changeImage(
  editor: Editor,
  pos: number,
  index: number,
  change: Partial<DocumentImage>,
  { typing = true }: { typing?: boolean } = {},
) {
  changeRow(
    editor,
    pos,
    (row) => ({
      ...row,
      figures: row.figures.map((f, i) => (i === index && f.kind === 'image' ? { ...f, image: { ...f.image, ...change } } : f)),
    }),
    { typing },
  );
}

/**
 * Changes the link card at pos, such as its caption as it's typed, which
 * groups with the typing around it unless typing is false.
 */
export function changeLink(
  editor: Editor,
  pos: number,
  change: Partial<Pick<LinkBlock, 'caption' | 'fixedValues'>>,
  { typing = true }: { typing?: boolean } = {},
) {
  const found = blockAt(editor, pos);
  if (found?.node.type.name === linkNode) {
    const link = found.node.attrs.block as LinkBlock;
    const tr = editor.state.tr.setNodeMarkup(pos, undefined, { block: { ...link, ...change } });
    editor.view.dispatch(typing ? tr : closeHistory(tr));
  }
}

/** Puts a chart beside the one in the row at pos, if the row has room, half and half. */
export function addBeside(editor: Editor, pos: number, chart: DocumentChart, side: Side = 'right') {
  addFigureBeside(editor, pos, { kind: 'chart', chart }, side);
}

/** Puts a figure, a chart or an image, beside the one in the row at pos, if the row has room, half and half. */
export function addFigureBeside(editor: Editor, pos: number, figure: Figure, side: Side = 'right') {
  const found = rowAt(editor, pos);
  if (!found || found.row.figures.length >= 2) {
    return;
  }
  replaceRow(editor, pos, (row) => {
    if (row.figures.length >= 2) {
      return row;
    }
    return { ...row, split: splits.start, figures: side === 'left' ? [figure, ...row.figures] : [...row.figures, figure] };
  });
}

/** Puts rows of their own, one after another, where the cursor is, as dropping several images does. */
export function insertRows(editor: Editor, rows: RowBlock[], slash: number | null = null) {
  rows.forEach((row, i) => insertBlock(editor, row, i === 0 ? slash : null));
}

/** Takes a figure out of its row. The last one in a row takes the row with it. */
export function removeFigure(editor: Editor, pos: number, index: number) {
  const found = rowAt(editor, pos);
  if (!found) {
    return;
  }
  if (found.row.figures.length <= 1) {
    removeBlock(editor, pos);
    return;
  }
  replaceRow(editor, pos, (row) => ({ ...row, figures: row.figures.filter((_, i) => i !== index) }));
}

/**
 * Gives a figure a row of its own, with the same height. The left one goes
 * above what's left of the row, and the right one below, so they read in the
 * same order. Returns where the figure's new row is.
 */
export function figureToOwnRow(editor: Editor, pos: number, index: number): number | null {
  const found = rowAt(editor, pos);
  if (!found || found.row.figures.length < 2) {
    return null;
  }
  const { row } = found;
  const own: RowBlock = { ...row, id: crypto.randomUUID(), split: splits.start, figures: [row.figures[index]!] };
  const rest: RowBlock = { ...row, figures: row.figures.filter((_, i) => i !== index) };
  const nodes = index === 0 ? [rowNodeFor(editor, own), rowNodeFor(editor, rest)] : [rowNodeFor(editor, rest), rowNodeFor(editor, own)];
  const tr = editor.state.tr.replaceWith(pos, pos + found.node.nodeSize, nodes);
  const at = index === 0 ? pos : pos + nodes[0]!.nodeSize;
  tr.setSelection(NodeSelection.create(tr.doc, at));
  editor.view.dispatch(step(tr));
  return at;
}

/** Where the row at pos can send a figure up to: the row above, if it's there and holds one figure. */
export function canGoBesideAbove(editor: Editor, pos: number): boolean {
  const above = rowAbove(editor, pos);
  return above !== null && above.row.figures.length === 1;
}

/** Moves a figure into the row above, beside the one there, on its right. */
export function figureBesideAbove(editor: Editor, pos: number, index: number) {
  const above = rowAbove(editor, pos);
  if (above && above.row.figures.length === 1) {
    const abovePos = pos - above.node.nodeSize;
    moveFigure(editor, { pos, index }, { pos: abovePos, side: 'right' });
  }
}

/**
 * Moves a figure to a side of another row, beside its figure, or to the other
 * side of its own, all as one step. A row it leaves empty goes.
 */
export function moveFigure(editor: Editor, from: { pos: number; index: number }, to: { pos: number; side: Side }) {
  const source = rowAt(editor, from.pos);
  const target = rowAt(editor, to.pos);
  const figure = source?.row.figures[from.index];
  if (!source || !target || !figure) {
    return;
  }
  let tr = editor.state.tr;
  if (from.pos === to.pos) {
    const { row } = source;
    const now: Side = from.index === 0 ? 'left' : 'right';
    if (row.figures.length < 2 || now === to.side) {
      return;
    }
    // Each keeps its width, on the other side.
    tr = tr.setNodeMarkup(from.pos, undefined, { block: { ...row, split: 12 - row.split, figures: [...row.figures].reverse() } });
  } else {
    if (target.row.figures.length >= 2) {
      return;
    }
    const joined: RowBlock = {
      ...target.row,
      split: splits.start,
      figures: to.side === 'left' ? [figure, ...target.row.figures] : [...target.row.figures, figure],
    };
    const left = source.row.figures.filter((_, i) => i !== from.index);
    const changeSource = (t: Transaction) =>
      left.length === 0
        ? t.delete(from.pos, from.pos + source.node.nodeSize)
        : t.setNodeMarkup(from.pos, undefined, { block: { ...source.row, figures: left } });
    // The later one first, so that the earlier one is still where it was.
    tr =
      from.pos > to.pos
        ? changeSource(tr).setNodeMarkup(to.pos, undefined, { block: joined })
        : changeSource(tr.setNodeMarkup(to.pos, undefined, { block: joined }));
    const at = from.pos < to.pos && left.length === 0 ? to.pos - source.node.nodeSize : to.pos;
    tr.setSelection(NodeSelection.create(tr.doc, at));
  }
  editor.view.dispatch(step(tr));
}

/** Where the block at index starts, or the end of the document for one past the last. */
function startOfBlock(editor: Editor, index: number): number {
  const { doc } = editor.state;
  let pos = 0;
  for (let i = 0; i < Math.min(index, doc.childCount); i++) {
    pos += doc.child(i).nodeSize;
  }
  return pos;
}

/**
 * Moves a figure to a row of its own before the block at index, as one step.
 * Alone in its row, the row moves with it. Returns where its row is now.
 */
export function figureToRowAt(editor: Editor, from: { pos: number; index: number }, index: number): number | null {
  const source = rowAt(editor, from.pos);
  const figure = source?.row.figures[from.index];
  if (!source || !figure) {
    return null;
  }
  const alone = source.row.figures.length === 1;
  const node = alone
    ? source.node
    : rowNodeFor(editor, { ...source.row, id: crypto.randomUUID(), split: splits.start, figures: [figure] });
  const to = startOfBlock(editor, index);
  const changeSource = (t: Transaction) =>
    alone
      ? t.delete(from.pos, from.pos + source.node.nodeSize)
      : t.setNodeMarkup(from.pos, undefined, {
          block: { ...source.row, figures: source.row.figures.filter((_, i) => i !== from.index) },
        });
  let tr = editor.state.tr;
  let at: number;
  if (to > from.pos) {
    // After it: put it in first, so that where the figure was is still where it was.
    tr = changeSource(tr.insert(to, node));
    at = alone ? to - source.node.nodeSize : to;
  } else {
    tr = changeSource(tr).insert(to, node);
    at = to;
  }
  tr.setSelection(NodeSelection.create(tr.doc, at));
  editor.view.dispatch(step(tr));
  return at;
}

/** Puts a copy of one figure, with an id of its own, in a row of its own just below its row. */
export function duplicateFigure(editor: Editor, pos: number, index: number): number | null {
  const found = rowAt(editor, pos);
  const figure = found?.row.figures[index];
  if (!found || !figure) {
    return null;
  }
  const copy: RowBlock = {
    ...found.row,
    id: crypto.randomUUID(),
    split: splits.start,
    // A copied image keeps its id: saving makes it a copy of its own.
    figures: [figure.kind === 'chart' ? { ...figure, chart: { ...figure.chart, id: crypto.randomUUID() } } : figure],
  };
  const to = pos + found.node.nodeSize;
  const tr = editor.state.tr.insert(to, rowNodeFor(editor, copy));
  tr.setSelection(NodeSelection.create(tr.doc, to));
  editor.view.dispatch(step(tr));
  return to;
}
