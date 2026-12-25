import { ActionIcon, Group, Menu, Paper, Tooltip } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { use, type ReactNode } from 'react';

import { AddBesideIcon, DuplicateIcon, GripIcon, PencilIcon, TrashIcon } from '../../../components/icons';
import { isLinkedChart, maxCharts, type Block, type LinkBlock, type RowBlock } from '../documentSlice';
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
  duplicateFigure,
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

/** Gives the keyboard back to a chart's handle, wherever the chart is drawn now. */
function focusChartHandle(editor: Editor, chartId: string) {
  requestAnimationFrame(() => {
    editor.view.dom.querySelector<HTMLElement>(`[data-handle-for="${CSS.escape(chartId)}"]`)?.focus();
  });
}

/**
 * A row or a link card in the editor. Pointing at it, selecting it, or
 * reaching its handle with the keyboard shows the handle: drag it to move the
 * block, or use the arrow keys, and click it for the rest.
 */
function BlockFrame({
  node,
  editor,
  getPos,
  tools = true,
  children,
}: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'> & {
  /** False for a row, whose charts each have their own. */
  tools?: boolean;
  children: ReactNode;
}) {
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
      {tools && (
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
      )}
      {children}
    </NodeViewWrapper>
  );
}

/** Where a row's block starts, read when it's needed, since blocks move. */
type At = () => number | null;

/**
 * The ways to move a chart, in its handle's menu. It's drawn as it opens, so
 * that what it offers fits the document as it is then, such as whether the
 * row above has room.
 */
function MoveItems({ editor, at, row, index }: { editor: Editor; at: At; row: RowBlock; index: number }) {
  const chartId = row.figures[index]!.chart.id;
  const pos = at();
  const shown = row.figures.filter((f) => !f.chart.pending).length;
  const act = (move: (p: number) => number | null | void) => () => {
    const p = at();
    if (p !== null && typeof move(p) === 'number') {
      focusChartHandle(editor, chartId);
    }
  };
  const { doc } = editor.state;
  const index0 = pos === null ? -1 : doc.resolve(pos).index(0);
  return (
    <>
      {/* Two charts in a row move up and down together. */}
      <Menu.Item disabled={index0 <= 0} onClick={act((p) => moveBlock(editor, p, -1))}>
        {shown === 2 ? 'Move the row up' : 'Move up'}
      </Menu.Item>
      <Menu.Item disabled={index0 < 0 || index0 >= doc.childCount - 1} onClick={act((p) => moveBlock(editor, p, 1))}>
        {shown === 2 ? 'Move the row down' : 'Move down'}
      </Menu.Item>
      {shown === 2 && <Menu.Item onClick={act((p) => figureToOwnRow(editor, p, index))}>Move to its own row</Menu.Item>}
      {pos !== null && canGoBesideAbove(editor, pos) && (
        <Menu.Item onClick={act((p) => figureBesideAbove(editor, p, index))}>Move beside the one above</Menu.Item>
      )}
    </>
  );
}

/**
 * A chart's tools, over its top right corner while it's pointed at or
 * selected: Edit, Add beside when the row has room, Duplicate, and Remove,
 * then the handle that moves it. The handle drags the chart above or below
 * another block, or beside a chart in a row with room. Its arrow keys move
 * the row, and clicking it offers the other ways to move.
 */
function FigureTools({ editor, at, row, index }: { editor: Editor; at: At; row: RowBlock; index: number }) {
  const actions = use(ChartActionsContext);
  const chart = row.figures[index]!.chart;
  const title = chart.title || 'Untitled chart';
  const shown = row.figures.filter((f) => !f.chart.pending).length;
  const withPos = (act: (p: number) => void) => () => {
    const p = at();
    if (p !== null) {
      act(p);
    }
  };
  const move = (by: -1 | 1) => {
    const p = at();
    if (p !== null && moveBlock(editor, p, by) !== null) {
      focusChartHandle(editor, chart.id);
    }
  };
  const tool = (label: string, icon: ReactNode, onClick: () => void, color = 'gray') => (
    <Tooltip label={label} withinPortal>
      <ActionIcon variant="subtle" color={color} size="sm" aria-label={`${label} ${title}`} onClick={onClick}>
        {icon}
      </ActionIcon>
    </Tooltip>
  );
  return (
    <Paper withBorder className="glint-figure-tools glint-card" p={2} contentEditable={false}>
      <Group gap={2} wrap="nowrap">
        {tool('Edit', <PencilIcon size={14} />, () => actions.editChart(chart.id))}
        {shown < 2 && (
          <Menu position="bottom-end">
            <Tooltip label="Add a chart beside it" withinPortal>
              <Menu.Target>
                <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Add beside ${title}`}>
                  <AddBesideIcon size={14} />
                </ActionIcon>
              </Menu.Target>
            </Tooltip>
            <Menu.Dropdown>
              <AddBesideItems rowId={row.id} />
            </Menu.Dropdown>
          </Menu>
        )}
        {tool('Duplicate', <DuplicateIcon size={14} />, withPos((p) => duplicateFigure(editor, p, index)))}
        {tool('Remove', <TrashIcon size={14} />, withPos((p) => removeFigure(editor, p, index)), 'red')}
        <Menu position="bottom-end" returnFocus={false}>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              data-handle-for={chart.id}
              aria-label={`Move ${title}`}
              title="Drag to move, or use the arrow keys. Click for more."
              style={{ cursor: 'grab', touchAction: 'none' }}
              onPointerDown={(event) => {
                if (event.button === 0) {
                  // Dragging doesn't select text on the way.
                  event.preventDefault();
                  event.currentTarget.focus();
                  dragFigure(editor, row.id, index, event.currentTarget, event.nativeEvent);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  event.stopPropagation();
                  move(event.key === 'ArrowUp' ? -1 : 1);
                }
              }}
            >
              <GripIcon size={14} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <MoveItems editor={editor} at={at} row={row} index={index} />
          </Menu.Dropdown>
        </Menu>
      </Group>
    </Paper>
  );
}

/** The ways to add a chart beside another, while the document has room for one. */
function AddBesideItems({ rowId }: { rowId: string }) {
  const actions = use(ChartActionsContext);
  if (!actions.hasRoom()) {
    return <Menu.Item disabled>A document holds at most {maxCharts} charts</Menu.Item>;
  }
  return (
    <>
      <Menu.Item onClick={() => actions.newChart(rowId)}>New chart</Menu.Item>
      <Menu.Item onClick={() => actions.copyChart('chart', rowId)}>Copy a saved chart…</Menu.Item>
      <Menu.Item onClick={() => actions.copyChart('dashboard', rowId)}>Copy a chart from a dashboard…</Menu.Item>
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
  const withPos = (act: (pos: number) => void) => {
    const pos = at();
    if (pos !== null) {
      act(pos);
    }
  };

  const edit: RowEditing = {
    onSplit: (split) => withPos((pos) => changeRow(editor, pos, (r) => ({ ...r, split }))),
    onHeight: (height) => withPos((pos) => changeRow(editor, pos, (r) => ({ ...r, height }))),
    caption: (index) => {
      const chart = row.figures[index]!.chart;
      return (
        <CaptionEditor
          documentId={actions.documentId}
          caption={chart.caption}
          onChange={(caption) => withPos((pos) => changeChart(editor, pos, chart.id, { caption }))}
        />
      );
    },
    tools: (index) => <FigureTools editor={editor} at={at} row={row} index={index} />,
    // Each value chosen is a step of its own, which Undo takes back.
    onValues: (index, fixedValues) =>
      withPos((pos) => changeChart(editor, pos, row.figures[index]!.chart.id, { fixedValues }, { typing: false })),
  };

  return (
    <BlockFrame node={node} editor={editor} getPos={getPos} tools={false}>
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
