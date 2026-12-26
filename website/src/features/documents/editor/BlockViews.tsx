import { ActionIcon, Button, Group, Menu, Paper, Text, Tooltip } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { use, useState, type ReactNode } from 'react';

import { AddBesideIcon, CaptionIcon, DuplicateIcon, GripIcon, PencilIcon, TrashIcon } from '../../../components/icons';
import { ToggleIconButton } from '../../../components/ToggleIconButton';
import { useAppSelector } from '../../../store';
import {
  figureId,
  isLinkedChart,
  isShown,
  maxCharts,
  resolveUpload,
  type Block,
  type LinkBlock,
  type RowBlock,
} from '../documentSlice';
import { FigureRow, PageContext, type RowEditing } from '../FigureRow';
import { LinkCard } from '../LinkCard';
import { CaptionEditor } from './CaptionEditor';
import { ChartActionsContext } from './chartActions';
import { dragFigure } from './figureDrag';
import { ImageDescription } from './ImageDescription';
import { blockName, figureName } from './nodes';
import {
  canGoBesideAbove,
  changeChart,
  changeImage,
  changeLink,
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

/** Gives the keyboard back to a figure's handle, wherever the figure is drawn now. */
function focusChartHandle(editor: Editor, figureId: string) {
  requestAnimationFrame(() => {
    editor.view.dom.querySelector<HTMLElement>(`[data-handle-for="${CSS.escape(figureId)}"]`)?.focus();
  });
}

/**
 * A row or a link card in the editor. Pointing at it, selecting it, or
 * reaching its handle with the keyboard shows its tools: Caption, for a link
 * card, and the handle. Drag the handle to move the block, or use the arrow
 * keys, and click it for the rest.
 */
function BlockFrame({
  node,
  editor,
  getPos,
  tools = true,
  caption,
  children,
}: Pick<NodeViewProps, 'node' | 'editor' | 'getPos'> & {
  /** False for a row, whose charts each have their own. */
  tools?: boolean;
  /** Whether it has a caption, which Caption turns on and off. */
  caption?: { on: boolean; onChange: (on: boolean) => void };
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
          <Group gap={2} wrap="nowrap">
            {caption && (
              <ToggleIconButton
                label="Caption"
                name={`Caption for ${name}`}
                on={caption.on}
                onChange={caption.onChange}
                icon={<CaptionIcon size={14} />}
                color="gray"
                size="sm"
              />
            )}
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
          </Group>
        </Paper>
      )}
      {children}
    </NodeViewWrapper>
  );
}

/** Where a row's block starts, read when it's needed, since blocks move. */
type At = () => number | null;

/**
 * The ways to move a figure, in its handle's menu. It's drawn as it opens, so
 * that what it offers fits the document as it is then, such as whether the
 * row above has room.
 */
function MoveItems({ editor, at, row, index }: { editor: Editor; at: At; row: RowBlock; index: number }) {
  const chartId = figureId(row.figures[index]!);
  const pos = at();
  const shown = row.figures.filter(isShown).length;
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
 * A figure's tools, over its top right corner while it's pointed at or
 * selected: Edit for a chart, Add beside when the row has room, Caption,
 * Duplicate, and Remove, then the handle that moves it. The handle drags the figure
 * above or below another block, or beside one in a row with room. Its arrow
 * keys move the row, and clicking it offers the other ways to move, and for
 * an image, its description, and Wide when it's alone in its row.
 */
function FigureTools({
  editor,
  at,
  row,
  index,
  onDescribe,
  captioned,
  onCaption,
}: {
  editor: Editor;
  at: At;
  row: RowBlock;
  index: number;
  onDescribe: () => void;
  /** Whether it has a caption, which Caption turns on and off. */
  captioned: boolean;
  onCaption: (on: boolean) => void;
}) {
  const actions = use(ChartActionsContext);
  const { hidden: hiddenFor } = use(PageContext);
  const figure = row.figures[index]!;
  /** Why the user doesn't get to see it, if it's a chart. Then it can't be changed or duplicated either. */
  const hidden = figure.kind === 'chart' ? hiddenFor?.(figure.chart) : undefined;
  const id = figureId(figure);
  const title = figureName(figure);
  const shown = row.figures.filter(isShown).length;
  const withPos = (act: (p: number) => void) => () => {
    const p = at();
    if (p !== null) {
      act(p);
    }
  };
  const move = (by: -1 | 1) => {
    const p = at();
    if (p !== null && moveBlock(editor, p, by) !== null) {
      focusChartHandle(editor, id);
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
        {figure.kind === 'chart' && !hidden && tool('Edit', <PencilIcon size={14} />, () => actions.editChart(figure.chart.id))}
        {shown < 2 && (
          <Menu position="bottom-end">
            <Tooltip label="Add a chart or an image beside it" withinPortal>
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
        <ToggleIconButton
          label="Caption"
          name={`Caption for ${title}`}
          on={captioned}
          onChange={onCaption}
          icon={<CaptionIcon size={14} />}
          color="gray"
          size="sm"
        />
        {!hidden && tool('Duplicate', <DuplicateIcon size={14} />, withPos((p) => duplicateFigure(editor, p, index)))}
        {tool('Remove', <TrashIcon size={14} />, withPos((p) => removeFigure(editor, p, index)), 'red')}
        <Menu position="bottom-end" returnFocus={false}>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              data-handle-for={id}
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
            {figure.kind === 'image' && (
              <>
                <Menu.Divider />
                <Menu.Item onClick={onDescribe}>Description…</Menu.Item>
                {shown === 1 && (
                  <Menu.CheckboxItem
                    checked={row.wide}
                    onChange={(wide) => withPos((p) => changeRow(editor, p, (r) => ({ ...r, wide })))()}
                  >
                    Wide
                  </Menu.CheckboxItem>
                )}
              </>
            )}
          </Menu.Dropdown>
        </Menu>
      </Group>
    </Paper>
  );
}

/** The ways to add a figure beside another: a chart, while the document has room for one, or an image. */
function AddBesideItems({ rowId }: { rowId: string }) {
  const actions = use(ChartActionsContext);
  return (
    <>
      {actions.hasRoom() ? (
        <>
          <Menu.Item onClick={() => actions.newChart(rowId)}>New chart</Menu.Item>
          <Menu.Item onClick={() => actions.copyChart('chart', rowId)}>Copy a saved chart…</Menu.Item>
          <Menu.Item onClick={() => actions.copyChart('dashboard', rowId)}>Copy a chart from a dashboard…</Menu.Item>
        </>
      ) : (
        <Menu.Item disabled>A document holds at most {maxCharts} charts</Menu.Item>
      )}
      <Menu.Divider />
      <ImageItem onPick={() => actions.pickImages(rowId)} />
    </>
  );
}

/** The menu item that adds an image, or says why it's off. */
export function ImageItem({ onPick }: { onPick: () => void }) {
  const { imagesOff } = use(ChartActionsContext);
  return (
    <Menu.Item disabled={!!imagesOff} onClick={onPick}>
      Image…
      {imagesOff && (
        <Text size="xs" c="dimmed" component="span" display="block">
          {imagesOff}
        </Text>
      )}
    </Menu.Item>
  );
}

export function RowView({ node, editor, getPos }: NodeViewProps) {
  const page = use(PageContext);
  const actions = use(ChartActionsContext);
  const row = node.attrs.block as RowBlock;
  const uploads = useAppSelector((s) => s.document.uploads);
  /** The image whose description is being written, by its place in the row. */
  const [describing, setDescribing] = useState<number | null>(null);
  /**
   * Figures whose caption was turned on but has nothing in it yet, by id, and
   * the one to write in at once. A caption with words in it is on anyway.
   */
  const [opened, setOpened] = useState<{ ids: ReadonlySet<string>; writing: string | null }>({
    ids: new Set(),
    writing: null,
  });
  const captionOf = (index: number) => {
    const figure = row.figures[index]!;
    return figure.kind === 'chart' ? figure.chart.caption : figure.image.caption;
  };
  const captioned = (index: number) => captionOf(index) !== '' || opened.ids.has(figureId(row.figures[index]!));
  const setCaption = (index: number, caption: string, options?: { typing: boolean }) => {
    const figure = row.figures[index]!;
    withPos((pos) =>
      figure.kind === 'chart'
        ? changeChart(editor, pos, figure.chart.id, { caption }, options)
        : changeImage(editor, pos, index, { caption }, options),
    );
  };
  /** On, it's ready to write. Off, its words go, in a step of their own, which Undo brings back. */
  const turnCaption = (index: number, on: boolean) => {
    const id = figureId(row.figures[index]!);
    const ids = new Set(opened.ids);
    if (on) {
      ids.add(id);
    } else {
      ids.delete(id);
      if (captionOf(index) !== '') {
        setCaption(index, '', { typing: false });
      }
    }
    setOpened({ ids, writing: on ? id : null });
  };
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
    caption: (index) =>
      captioned(index) ? (
        <CaptionEditor
          documentId={actions.documentId}
          caption={captionOf(index)}
          autoFocus={opened.writing === figureId(row.figures[index]!)}
          onChange={(caption) => setCaption(index, caption)}
        />
      ) : null,
    tools: (index) => (
      <FigureTools
        editor={editor}
        at={at}
        row={row}
        index={index}
        onDescribe={() => setDescribing(index)}
        captioned={captioned(index)}
        onCaption={(on) => turnCaption(index, on)}
      />
    ),
    // Each value chosen is a step of its own, which Undo takes back.
    onValues: (index, fixedValues) => {
      const figure = row.figures[index]!;
      if (figure.kind === 'chart') {
        withPos((pos) => changeChart(editor, pos, figure.chart.id, { fixedValues }, { typing: false }));
      }
    },
    // An image named by its file says little to someone who can't see it.
    marker: (index) => {
      const figure = row.figures[index]!;
      const shownAs = figure.kind === 'image' ? resolveUpload(figure, figure.upload ? uploads[figure.upload] : undefined) : null;
      if (!shownAs || shownAs.upload || !shownAs.image.namedByFile) {
        return null;
      }
      return (
        <Button
          size="compact-xs"
          variant="default"
          className="glint-image-marker"
          contentEditable={false}
          onClick={() => setDescribing(index)}
        >
          Add a description
        </Button>
      );
    },
    onRemove: (index) => withPos((pos) => removeFigure(editor, pos, index)),
  };

  const described = describing === null ? undefined : row.figures[describing];
  return (
    <BlockFrame node={node} editor={editor} getPos={getPos} tools={false}>
      <FigureRow block={row} {...page} edit={edit} />
      {described?.kind === 'image' && (
        <ImageDescription
          description={described.image.description}
          onClose={() => setDescribing(null)}
          onSave={(description) => {
            const index = describing!;
            setDescribing(null);
            withPos((pos) => changeImage(editor, pos, index, { description, namedByFile: false }, { typing: false }));
          }}
        />
      )}
    </BlockFrame>
  );
}

export function LinkView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const actions = use(ChartActionsContext);
  const block = node.attrs.block as LinkBlock;
  /**
   * Whether its caption was turned on with nothing in it yet, and whether to
   * write in it at once. A caption with words in it is on anyway.
   */
  const [opened, setOpened] = useState<'no' | 'yes' | 'writing'>('no');
  const captioned = block.caption !== '' || opened !== 'no';
  const setCaption = (caption: string, options?: { typing: boolean }) => {
    const pos = getPos();
    if (typeof pos === 'number') {
      changeLink(editor, pos, { caption }, options);
    }
  };
  /** On, it's ready to write. Off, its words go, in a step of their own, which Undo brings back. */
  const turnCaption = (on: boolean) => {
    if (!on && block.caption !== '') {
      setCaption('', { typing: false });
    }
    setOpened(on ? 'writing' : 'no');
  };
  return (
    <BlockFrame node={node} editor={editor} getPos={getPos} caption={{ on: captioned, onChange: turnCaption }}>
      <LinkCard
        block={block}
        editing
        onValues={(fixedValues) => updateAttributes({ block: { ...block, fixedValues } })}
        caption={
          captioned ? (
            <CaptionEditor
              documentId={actions.documentId}
              caption={block.caption}
              autoFocus={opened === 'writing'}
              onChange={(caption) => setCaption(caption)}
            />
          ) : null
        }
      />
    </BlockFrame>
  );
}
