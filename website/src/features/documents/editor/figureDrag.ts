import type { Editor } from '@tiptap/core';

import { holdStill } from '../holdStill';
import { landing, type Landing, type RowBox } from '../rows';
import { moveFigure, rowPos } from './operations';

/** Where each row is on the screen now, with how many figures it shows. */
function rowBoxes(root: HTMLElement): RowBox[] {
  return [...root.querySelectorAll<HTMLElement>('[data-row-id]')].map((element) => {
    const box = element.getBoundingClientRect();
    return {
      id: element.dataset.rowId!,
      figures: Number(element.dataset.figures),
      left: box.left,
      right: box.right,
      top: box.top,
      bottom: box.bottom,
    };
  });
}

/**
 * Drags a figure, from a pointer pressed on its grip, onto the side of
 * another in a row with room, or to the other side of its own row. The row
 * it would land in shows the side while it's dragged. Let go anywhere else,
 * or press Escape, and it stays where it was.
 */
export function dragFigure(editor: Editor, rowId: string, index: number, start: PointerEvent) {
  const root = editor.view.dom;
  const figure = (start.target as HTMLElement).closest<HTMLElement>('.glint-figure');
  const release = holdStill(start.target as Element);
  let target: Landing | null = null;
  let marked: HTMLElement | null = null;

  const mark = (next: Landing | null) => {
    marked?.removeAttribute('data-landing');
    marked = next ? root.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(next.rowId)}"]`) : null;
    marked?.setAttribute('data-landing', next!.side);
  };
  const move = (event: PointerEvent) => {
    target = landing(rowBoxes(root), { rowId, index }, { x: event.clientX, y: event.clientY });
    mark(target);
  };
  const stop = () => {
    release();
    mark(null);
    figure?.removeAttribute('data-dragging');
    document.body.style.removeProperty('cursor');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', drop);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', escape, true);
  };
  const drop = () => {
    const to = target;
    stop();
    const from = rowPos(editor, rowId);
    const at = to && rowPos(editor, to.rowId);
    if (to && from !== null && at !== null && at !== undefined) {
      moveFigure(editor, { pos: from, index }, { pos: at, side: to.side });
    }
  };
  const cancel = () => {
    target = null;
    stop();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  figure?.setAttribute('data-dragging', 'true');
  document.body.style.cursor = 'grabbing';
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', drop);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', escape, true);
}
