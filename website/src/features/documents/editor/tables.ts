import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { selectedRect, TableMap } from '@tiptap/pm/tables';

import type { CellAlign } from '../documentSlice';

/** Whether a table's first row, and its first column, are headers, as a table block keeps them. */
export interface TableHeaders {
  headerRow: boolean;
  headerColumn: boolean;
}

/** The table the cursor, or the cells selected, are in, and where its content starts, or null. */
export function tableAround(editor: Editor): { table: PMNode; start: number } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.spec.tableRole === 'table') {
      return { table: node, start: $from.start(depth) };
    }
  }
  return null;
}

const isHeader = (cell: PMNode | null | undefined) => cell?.type.spec.tableRole === 'header_cell';

/** The headers of the table the cursor is in, read as blocks.ts reads them, or null outside a table. */
export function tableHeaders(editor: Editor): TableHeaders | null {
  const around = tableAround(editor);
  if (!around) {
    return null;
  }
  const rows: PMNode[][] = [];
  around.table.forEach((row) => {
    const cells: PMNode[] = [];
    row.forEach((cell) => cells.push(cell));
    rows.push(cells);
  });
  const headerRow = rows.length > 0 && rows[0]!.length > 0 && rows[0]!.every(isHeader);
  const below = headerRow ? rows.slice(1) : rows;
  return { headerRow, headerColumn: below.length > 0 && below.every((cells) => isHeader(cells[0])) };
}

/** What alignment applies to: the cells selected, or the cursor's, their whole columns, or their whole rows. */
export type AlignScope = 'cells' | 'column' | 'row';

/** Lines up the text of the cells the scope covers. Left is how a cell starts, so it's kept as no alignment. */
export function alignCells(editor: Editor, scope: AlignScope, align: CellAlign): boolean {
  if (!tableAround(editor)) {
    return false;
  }
  const { state } = editor;
  const rect = selectedRect(state);
  const map = TableMap.get(rect.table);
  const area = {
    left: scope === 'row' ? 0 : rect.left,
    right: scope === 'row' ? map.width : rect.right,
    top: scope === 'column' ? 0 : rect.top,
    bottom: scope === 'column' ? map.height : rect.bottom,
  };
  const tr = state.tr;
  for (const pos of map.cellsInRect(area)) {
    const cell = rect.table.nodeAt(pos);
    if (cell) {
      tr.setNodeMarkup(rect.tableStart + pos, null, { ...cell.attrs, align: align === 'left' ? null : align || null });
    }
  }
  editor.view.dispatch(tr);
  return true;
}

/** How the cell with the cursor lines up: left unless it's set otherwise. */
export function cellAlign(editor: Editor): CellAlign {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    const role = node.type.spec.tableRole;
    if (role === 'cell' || role === 'header_cell') {
      const align = String(node.attrs.align ?? '');
      return align === 'center' || align === 'right' ? align : 'left';
    }
  }
  return '';
}
