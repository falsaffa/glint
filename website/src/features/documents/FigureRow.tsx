import { Box } from '@mantine/core';
import { createContext } from 'react';

import { ChartFigure } from './ChartFigure';
import type { Block } from './documentSlice';

/** Lines of text stay short enough to read comfortably. */
export const textWidth = 680;
/** Rows of figures can be wider than text, so that two side by side aren't cramped. */
export const rowWidth = 1040;

/** What a document's blocks need from the page, wherever they're drawn, such as in the editor. */
export interface Page {
  /** Below 768px wide, rows stack. */
  narrow: boolean;
  /** A chart came near the screen, so it's time to run it. */
  onNear: (chartId: string) => void;
}

export const PageContext = createContext<Page>({ narrow: false, onNear: () => {} });

/** One or two figures side by side, sharing the width as the split says, in twelfths. */
export function FigureRow({ block, narrow, onNear }: { block: Extract<Block, { kind: 'row' }> } & Page) {
  const { figures, split, height } = block;
  return (
    <Box
      w="100%"
      maw={rowWidth}
      mx="auto"
      display="flex"
      style={{ flexDirection: narrow ? 'column' : 'row', gap: 'var(--mantine-spacing-md)' }}
    >
      {figures.map((figure, i) => (
        <Box
          key={figure.chart.id}
          miw={0}
          style={{ flex: narrow || figures.length === 1 ? '1 1 100%' : `${i === 0 ? split : 12 - split} 1 0` }}
        >
          <ChartFigure chart={figure.chart} height={height} onNear={onNear} />
        </Box>
      ))}
    </Box>
  );
}
