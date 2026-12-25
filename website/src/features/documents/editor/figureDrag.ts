import type { Editor } from '@tiptap/core';

import { holdStill } from '../holdStill';
import { landing, type BlockBox, type Landing } from '../rows';
import { figureToRowAt, moveFigure, rowPos } from './operations';
import { rowNode } from './nodes';

/** How far the pointer moves before pressing a handle becomes dragging it, rather than a click. */
const dragAfter = 4;

/** Where each block of the document is on the screen now, a row by its figures' own box. */
function blockBoxes(editor: Editor): BlockBox[] {
  const boxes: BlockBox[] = [];
  editor.state.doc.forEach((node, offset) => {
    const dom = editor.view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) {
      return;
    }
    const row = node.type.name === rowNode ? dom.querySelector<HTMLElement>('[data-row-id]') : null;
    const box = (row ?? dom).getBoundingClientRect();
    boxes.push({
      top: box.top,
      bottom: box.bottom,
      left: box.left,
      right: box.right,
      ...(row ? { row: { id: row.dataset.rowId!, figures: Number(row.dataset.figures) } } : {}),
    });
  });
  return boxes;
}

/**
 * Drags a figure by its handle: between two blocks, into a row of its own,
 * or onto the side of a chart in a row with room. A line shows where it would
 * go between blocks, and a row it would join shows the side. Let go where it
 * would stay as it is, or press Escape, and nothing changes. A press that
 * doesn't move is a click, which opens the handle's menu.
 */
export function dragFigure(editor: Editor, rowId: string, index: number, handle: HTMLElement, start: PointerEvent) {
  const figure = handle.closest<HTMLElement>('.glint-figure');
  const page = editor.view.dom.parentElement?.parentElement ?? editor.view.dom;
  let release: (() => void) | null = null;
  let target: Landing | null = null;
  let marked: HTMLElement | null = null;
  let line: HTMLElement | null = null;

  const show = (next: Landing | null, boxes: BlockBox[]) => {
    marked?.removeAttribute('data-landing');
    marked = null;
    line?.remove();
    line = null;
    if (next?.kind === 'beside') {
      marked = editor.view.dom.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(next.rowId)}"]`);
      marked?.setAttribute('data-landing', next.side);
    } else if (next?.kind === 'between' && boxes.length > 0) {
      const above = boxes[next.index - 1];
      const below = boxes[next.index];
      const y = above && below ? (above.bottom + below.top) / 2 : below ? below.top - 8 : above!.bottom + 8;
      line = document.createElement('div');
      line.className = 'glint-drop-line';
      line.style.top = `${y - page.getBoundingClientRect().top - 2}px`;
      page.append(line);
    }
  };
  const begin = () => {
    release = holdStill(handle);
    figure?.setAttribute('data-dragging', 'true');
    document.body.style.cursor = 'grabbing';
  };
  const move = (event: PointerEvent) => {
    if (!release) {
      if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < dragAfter) {
        return;
      }
      begin();
    }
    const boxes = blockBoxes(editor);
    target = landing(boxes, { rowId, index }, { x: event.clientX, y: event.clientY });
    show(target, boxes);
  };
  const stop = () => {
    release?.();
    show(null, []);
    figure?.removeAttribute('data-dragging');
    document.body.style.removeProperty('cursor');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', drop);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', escape, true);
  };
  const drop = () => {
    const dragged = release !== null;
    const to = target;
    stop();
    const from = rowPos(editor, rowId);
    if (!dragged || !to || from === null) {
      return;
    }
    if (to.kind === 'between') {
      figureToRowAt(editor, { pos: from, index }, to.index);
      return;
    }
    const at = rowPos(editor, to.rowId);
    if (at !== null) {
      moveFigure(editor, { pos: from, index }, { pos: at, side: to.side });
    }
  };
  const cancel = () => {
    target = null;
    stop();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && release) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', drop);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', escape, true);
}
