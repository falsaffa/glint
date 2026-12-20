import { Box, Stack } from '@mantine/core';
import { useState } from 'react';

import { Chart, ChartProblems } from './Chart';
import type { CheckedDraft } from './draft';

interface Props {
  checked: CheckedDraft;
  /** In pixels, or "fill" to take the height of the parent. */
  height: number | 'fill';
}

/** Draws a chart that's being edited. While it has a problem, the last one that worked stays, faded. */
export function ChartPreview({ checked: { drawable, problems }, height }: Props) {
  const [lastDrawn, setLastDrawn] = useState(drawable);
  if (drawable && drawable !== lastDrawn) {
    setLastDrawn(drawable);
  }
  return (
    <Stack gap="sm" h={height === 'fill' ? '100%' : undefined}>
      {!drawable && <ChartProblems problems={problems} />}
      {lastDrawn && (
        <Box flex={height === 'fill' ? 1 : undefined} opacity={drawable ? 1 : 0.35} aria-hidden={!drawable}>
          <Chart {...lastDrawn} height={height} />
        </Box>
      )}
    </Stack>
  );
}
