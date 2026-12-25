import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, TextSelection, type Transaction } from '@tiptap/pm/state';

import type { Block } from '../documentSlice';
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
  // At the end, a line after it to type on.
  if (after >= tr.doc.content.size) {
    tr = tr.insert(after, editor.schema.nodes.paragraph!.create());
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1)));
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
