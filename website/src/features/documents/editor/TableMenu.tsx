import { ActionIcon, Menu, Tooltip } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { CellSelection } from '@tiptap/pm/tables';
import { useEditorState } from '@tiptap/react';
import { useState } from 'react';

import { TableIcon } from '../../../components/icons';
import type { CellAlign } from '../documentSlice';
import { alignCells, cellAlign, tableAround, tableHeaders, type AlignScope } from './tables';

const aligns: { align: Exclude<CellAlign, ''>; label: string }[] = [
  { align: 'left', label: 'Left' },
  { align: 'center', label: 'Center' },
  { align: 'right', label: 'Right' },
];

const button = 28;
const gap = 8;

/**
 * Where the button goes: beside the top of the table the cursor is in, at its
 * right, in the page's own coordinates. Without room there, as in a narrow
 * window, it goes above the table's corner.
 */
function placeFor(editor: Editor): { top: number; left: number } | null {
  const around = tableAround(editor);
  const dom = around && editor.view.nodeDOM(around.start - 1);
  if (!(dom instanceof HTMLElement)) {
    return null;
  }
  const right = dom.offsetLeft + dom.offsetWidth;
  const room = (dom.offsetParent?.clientWidth ?? Infinity) - right;
  return room >= button + gap
    ? { top: dom.offsetTop + 4, left: right + gap }
    : { top: dom.offsetTop - button - 4, left: right - button };
}

/**
 * What can be done to the table the cursor is in, from a button at its right
 * while it's being written: its header row and column, either or both, how
 * the text of its cells, a column, or a row lines up, and its rows and
 * columns.
 */
export function TableMenu({ editor }: { editor: Editor }) {
  const [opened, setOpened] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      place: placeFor(e),
      focused: e.isFocused,
      headers: tableHeaders(e),
      align: cellAlign(e),
      many: e.state.selection instanceof CellSelection && e.state.selection.ranges.length > 1,
    }),
  });
  const { place, focused, headers, align, many } = state;
  // While its menu is open the keyboard is in the menu, not the text.
  if (!place || !headers || !(focused || opened)) {
    return null;
  }
  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => () =>
    void command(editor.chain()).run();
  const scopes: { scope: AlignScope; label: string }[] = [
    { scope: 'cells', label: many ? 'Align cells' : 'Align cell' },
    { scope: 'column', label: 'Align column' },
    { scope: 'row', label: 'Align row' },
  ];

  return (
    <Menu
      position="bottom-start"
      opened={opened}
      onChange={(open) => {
        setOpened(open);
        // Back to the cell, rather than to the button, which goes once the text hasn't the keyboard. At
        // once, not a frame later as Tiptap's focus does, which could put back the cursor from before a click.
        if (!open) {
          editor.view.focus();
        }
      }}
      returnFocus={false}
    >
      <Menu.Target>
        <Tooltip label="Table options" disabled={opened}>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="md"
            aria-label="Table options"
            pos="absolute"
            top={place.top}
            left={place.left}
            // Choosing it mustn't take the cursor out of the table.
            onMouseDown={(event) => event.preventDefault()}
          >
            <TableIcon size={16} />
          </ActionIcon>
        </Tooltip>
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
                  // Only the cell with the cursor says how it's lined up: left, unless it's set otherwise.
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
