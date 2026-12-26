import { Box, Loader, Stack } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { lazy, Suspense } from 'react';

import { isLinkedChart, type Block } from './documentSlice';
import { DocumentTable } from './DocumentTable';
import { FigureRow, rowWidth, textWidth } from './FigureRow';
import { LinkCard } from './LinkCard';

// Only documents with text need it.
const Markdown = lazy(() => import('../../components/Markdown'));

/** Below this, rows stack: each figure takes the full width. */
const stackBelow = 768;

/** Whether the window is too narrow for figures side by side. */
export const useNarrow = () => useMediaQuery(`(max-width: ${stackBelow - 1}px)`) ?? false;

const inText = (block: Block | undefined) => block?.kind === 'text' || block?.kind === 'table';

/**
 * The blocks as they read. A table is part of the text around it, so it's as
 * far from that text as a paragraph is, as in the editor, where it's written
 * among the text.
 */
export function DocumentBody({ blocks, ...rest }: { blocks: Block[] } & Omit<BlockProps, 'block' | 'mt'>) {
  return (
    <Stack align="center" gap="lg" w="100%">
      {blocks.map((block, i) => {
        const before = blocks[i - 1];
        const tight = inText(block) && inText(before) && (block.kind === 'table' || before!.kind === 'table');
        // As far as one paragraph is from the next, in design/text.css.
        const mt = tight ? 'calc(12px - var(--mantine-spacing-lg))' : undefined;
        return <BlockView key={block.id} block={block} mt={mt} {...rest} />;
      })}
    </Stack>
  );
}

interface BlockProps {
  block: Block;
  /** Closer to the block before than blocks are. */
  mt?: string;
  narrow: boolean;
  onNear: (chartId: string) => void;
  /** Where a chart's title goes, to open it in the chart editor, if it does. */
  opens?: (chartId: string) => string;
}

function BlockView({ block, mt, narrow, onNear, opens }: BlockProps) {
  if (block.kind === 'text') {
    return (
      <Box w="100%" maw={textWidth} mt={mt}>
        <Suspense fallback={<Loader size="xs" aria-label="Loading text" />}>
          <Markdown text={block.markdown} fullWidthTables />
        </Suspense>
      </Box>
    );
  }
  if (block.kind === 'table') {
    return <DocumentTable block={block} mt={mt} />;
  }
  if (block.kind === 'link') {
    return (
      <Box w="100%" maw={isLinkedChart(block) ? rowWidth : textWidth}>
        <LinkCard block={block} />
      </Box>
    );
  }
  return <FigureRow block={block} narrow={narrow} onNear={onNear} opens={opens} />;
}
