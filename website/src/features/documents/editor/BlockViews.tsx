import { ActionIcon, Menu, Paper } from '@mantine/core';
import type { Editor } from '@tiptap/core';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { use, type ReactNode } from 'react';

import { isLinkedChart, type Block, type LinkBlock } from '../documentSlice';
import { FigureRow, PageContext } from '../FigureRow';
import { LinkCard } from '../LinkCard';
import { blockName } from './nodes';
import { duplicateBlock, moveBlock, removeBlock } from './operations';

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

export function RowView({ node, editor, getPos }: NodeViewProps) {
  const page = use(PageContext);
  return (
    <BlockFrame node={node} editor={editor} getPos={getPos}>
      <FigureRow block={node.attrs.block as Extract<Block, { kind: 'row' }>} {...page} />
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
