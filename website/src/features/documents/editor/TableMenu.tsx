import { Button, Menu } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { useEditorState } from '@tiptap/react';

import type { CellAlign } from '../documentSlice';
import { alignCells, cellAlign, tableHeaders, type AlignScope } from './tables';

const aligns: { align: Exclude<CellAlign, ''>; label: string }[] = [
  { align: 'left', label: 'Left' },
  { align: 'center', label: 'Center' },
  { align: 'right', label: 'Right' },
];

/**
 * What can be done to the table the cursor is in: its header row and column,
 * either or both, how the text of its cells, a column, or a row lines up, and
 * its rows and columns.
 */
export function TableMenu({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      headers: tableHeaders(e),
      align: cellAlign(e),
      many: e.state.selection instanceof CellSelection && e.state.selection.ranges.length > 1,
    }),
  });
  if (!state.headers) {
    return null;
  }
  const { headers, align, many } = state;
  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => () =>
    void command(editor.chain().focus()).run();
  const scopes: { scope: AlignScope; label: string }[] = [
    { scope: 'cells', label: many ? 'Align cells' : 'Align cell' },
    { scope: 'column', label: 'Align column' },
    { scope: 'row', label: 'Align row' },
  ];

  return (
    <Menu position="bottom-start">
      <Menu.Target>
        <Button size="xs" variant="default" aria-label="Table options" rightSection={<span aria-hidden>▾</span>}>
          Table
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Headers, shaded</Menu.Label>
        <Menu.CheckboxItem
          checked={headers.headerRow}
          onChange={run((c) => c.toggleHeaderRow())}
          closeMenuOnClick
        >
          Header row
        </Menu.CheckboxItem>
        <Menu.CheckboxItem
          checked={headers.headerColumn}
          onChange={run((c) => c.toggleHeaderColumn())}
          closeMenuOnClick
        >
          Header column
        </Menu.CheckboxItem>
        <Menu.Divider />
        {scopes.map(({ scope, label }) => (
          <Menu.Sub key={scope}>
            <Menu.Sub.Target>
              <Menu.Sub.Item>{label}</Menu.Sub.Item>
            </Menu.Sub.Target>
            <Menu.Sub.Dropdown>
              {aligns.map((a) => (
                <Menu.RadioItem
                  key={a.align}
                  value={a.align}
                  // Only the cell with the cursor says how it's lined up.
                  checked={scope === 'cells' && !many && align === a.align}
                  onChange={() => alignCells(editor, scope, a.align)}
                  closeMenuOnClick
                >
                  {a.label}
                </Menu.RadioItem>
              ))}
            </Menu.Sub.Dropdown>
          </Menu.Sub>
        ))}
        <Menu.Divider />
        <Menu.Item onClick={run((c) => c.addRowBefore())}>Add row above</Menu.Item>
        <Menu.Item onClick={run((c) => c.addRowAfter())}>Add row below</Menu.Item>
        <Menu.Item onClick={run((c) => c.addColumnBefore())}>Add column left</Menu.Item>
        <Menu.Item onClick={run((c) => c.addColumnAfter())}>Add column right</Menu.Item>
        <Menu.Divider />
        <Menu.Item onClick={run((c) => c.deleteRow())}>Delete row</Menu.Item>
        <Menu.Item onClick={run((c) => c.deleteColumn())}>Delete column</Menu.Item>
        <Menu.Item color="red" onClick={run((c) => c.deleteTable())}>
          Delete table
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
