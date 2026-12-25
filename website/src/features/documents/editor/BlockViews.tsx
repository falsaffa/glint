import { ActionIcon, Group, Menu, Paper } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { use, type ReactNode } from 'react';

import { isLinkedChart, type Block, type LinkBlock, type RowBlock } from '../documentSlice';
import { FigureRow, PageContext, type RowEditing } from '../FigureRow';
import { LinkCard } from '../LinkCard';
import { CaptionEditor } from './CaptionEditor';
import { ChartActionsContext } from './chartActions';
import { dragFigure } from './figureDrag';
import { blockName } from './nodes';
import {
  canGoBesideAbove,
  changeChart,
  changeRow,
  duplicateBlock,
  figureBesideAbove,
  figureToOwnRow,
  moveBlock,
  removeBlock,
  removeFigure,
} from './operations';

/** Gives the keyboard back to a block's handle, once the block is drawn in its new place. */
function focusHandle(editor: Editor, pos: number) {
  requestAnimationFrame(() => {
    const dom = editor.view.nodeDOM(pos);
    if (dom instanceof HTMLElement) {
      dom.querySelector<HTMLElement>('[data-drag-handle]')?.focus();
    }
  });
}

/**
 * A row or a link card in the editor. Pointing at it, selecting it, or
 * reaching its handle with the keyboard shows the handle: drag it to move the
 * block, or use the arrow keys, and click it for the rest.
 */
function BlockFrame({ node, editor, getPos, children }: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'> & { children: ReactNode }) {
  const block = node.attrs.block as Block;
  const name = blockName(block);
  const at = () => {
    const pos = getPos();
    return typeof pos === 'number' ? pos : null;
  };
  const move = (by: -1 | 1) => {
    const pos = at();
    const to = pos === null ? null : moveBlock(editor, pos, by);
    if (to !== null) {
      focusHandle(editor, to);
    }
  };
  const duplicate = () => {
    const pos = at();
    if (pos !== null && duplicateBlock(editor, pos) !== null) {
      editor.commands.focus();
    }
  };
  const remove = () => {
    const pos = at();
    if (pos !== null) {
      removeBlock(editor, pos);
    }
  };
  return (
    <NodeViewWrapper
      className="glint-block-frame"
      data-kind={block.kind === 'link' && isLinkedChart(block) ? 'linked-chart' : block.kind}
    >
      {/* Its tools float over it, as text's do on a dashboard, so the block keeps its size and place. */}
      <Paper withBorder className="glint-block-tools glint-card" p={2} contentEditable={false}>
        <Menu position="bottom-start" returnFocus={false}>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              data-drag-handle
              draggable
              aria-label={`Move ${name}`}
              title="Drag to move, or use the arrow keys. Click for more."
              onKeyDown={(event) => {
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  event.stopPropagation();
                  move(event.key === 'ArrowUp' ? -1 : 1);
                }
              }}
            >
              ⠿
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={() => move(-1)}>Move up</Menu.Item>
            <Menu.Item onClick={() => move(1)}>Move down</Menu.Item>
            <Menu.Item onClick={duplicate}>Duplicate</Menu.Item>
            <Menu.Divider />
            <Menu.Item color="red" onClick={remove}>
              Remove
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Paper>
      {children}
    </NodeViewWrapper>
  );
}

/**
 * A figure's menu. It's drawn as it opens, so that what it offers fits the
 * document as it is then, such as whether the row above has room.
 */
function FigureMenuItems({
  editor,
  at,
  row,
  index,
}: {
  editor: Editor;
  at: () => number | null;
  row: RowBlock;
  index: number;
}) {
  const actions = use(ChartActionsContext);
  const chart = row.figures[index]!.chart;
  const pos = at();
  const shown = row.figures.filter((f) => !f.chart.pending).length;
  const withPos = (act: (p: number) => void) => () => {
    const p = at();
    if (p !== null) {
      act(p);
    }
  };
  return (
    <>
      <Menu.Item onClick={() => actions.editChart(chart.id)}>Edit chart</Menu.Item>
      {shown < 2 && actions.hasRoom() && (
        <Menu.Sub>
          <Menu.Sub.Target>
            <Menu.Sub.Item>Add beside</Menu.Sub.Item>
          </Menu.Sub.Target>
          <Menu.Sub.Dropdown>
            <Menu.Item onClick={() => actions.newChart(row.id)}>New chart</Menu.Item>
            <Menu.Item onClick={() => actions.copyChart('chart', row.id)}>Copy a saved chart…</Menu.Item>
            <Menu.Item onClick={() => actions.copyChart('dashboard', row.id)}>Copy a chart from a dashboard…</Menu.Item>
          </Menu.Sub.Dropdown>
        </Menu.Sub>
      )}
      {shown === 2 && <Menu.Item onClick={withPos((p) => figureToOwnRow(editor, p, index))}>Move to its own row</Menu.Item>}
      {pos !== null && canGoBesideAbove(editor, pos) && (
        <Menu.Item onClick={withPos((p) => figureBesideAbove(editor, p, index))}>Move beside the one above</Menu.Item>
      )}
      <Menu.Divider />
      <Menu.Item color="red" onClick={withPos((p) => removeFigure(editor, p, index))}>
        Remove chart
      </Menu.Item>
    </>
  );
}

export function RowView({ node, editor, getPos }: NodeViewProps) {
  const page = use(PageContext);
  const actions = use(ChartActionsContext);
  const row = node.attrs.block as RowBlock;
  const at = () => {
    const pos = getPos();
    return typeof pos === 'number' ? pos : null;
  };
  const withPos = (act: (pos: number) => void) => () => {
    const pos = at();
    if (pos !== null) {
      act(pos);
    }
  };
  const edit: RowEditing = {
    onSplit: (split) => withPos((pos) => changeRow(editor, pos, (r) => ({ ...r, split })))(),
    onHeight: (height) => withPos((pos) => changeRow(editor, pos, (r) => ({ ...r, height })))(),
    caption: (index) => {
      const chart = row.figures[index]!.chart;
      return (
        <CaptionEditor
          documentId={actions.documentId}
          caption={chart.caption}
          onChange={(caption) => withPos((pos) => changeChart(editor, pos, chart.id, { caption }))()}
        />
      );
    },
    tools: (index) => {
      const title = row.figures[index]!.chart.title || 'Untitled chart';
      return (
        <Paper withBorder className="glint-figure-tools glint-card" p={2} contentEditable={false}>
          <Group gap={0} wrap="nowrap">
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label={`Drag ${title} beside another chart`}
              title="Drag onto the side of a chart in a row with room"
              style={{ cursor: 'grab', touchAction: 'none' }}
              onPointerDown={(event) => {
                if (event.button === 0) {
                  event.preventDefault();
                  dragFigure(editor, row.id, index, event.nativeEvent);
                }
              }}
            >
              ⋮⋮
            </ActionIcon>
            <Menu position="bottom-start">
              <Menu.Target>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Chart: ${title}`}>
                  ⋯
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <FigureMenuItems editor={editor} at={at} row={row} index={index} />
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Paper>
      );
    },
  };

  return (
    <BlockFrame node={node} editor={editor} getPos={getPos}>
      <FigureRow block={row} {...page} edit={edit} />
    </BlockFrame>
  );
}

export function LinkView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const block = node.attrs.block as LinkBlock;
  return (
    <BlockFrame node={node} editor={editor} getPos={getPos}>
      <LinkCard
        block={block}
        editing
        onValues={(fixedValues) => updateAttributes({ block: { ...block, fixedValues } })}
      />
    </BlockFrame>
  );
}
