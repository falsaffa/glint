import { Alert, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { useAppDispatch } from '../../store';
import { FolderItems } from '../folders/FolderItems';
import { copySavedChart } from './dashboardSlice';
import type { GridBox } from './layout';

/**
 * Picks a saved chart to copy into the dashboard. The copy is the dashboard's
 * own: changing it, or the saved chart, never changes the other. It goes in the
 * given box of the grid, or at the bottom.
 */
export function CopyChartDialog({ box, onClose }: { box: GridBox | null; onClose: () => void }) {
  const dispatch = useAppDispatch();
  const [copying, setCopying] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const copy = async (id: string) => {
    setCopying(id);
    setFailure(null);
    const action = await dispatch(copySavedChart({ chartId: id, box }));
    setCopying(null);
    if (copySavedChart.rejected.match(action)) {
      setFailure(action.payload ?? 'The chart couldn’t be copied.');
    } else {
      onClose();
    }
  };

  return (
    <Modal opened onClose={onClose} title="Copy a saved chart" size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          The dashboard gets its own copy, with its filters. Changing it won’t change the saved chart.
        </Text>
        {failure && <Alert color="red">{failure}</Alert>}
        <FolderItems kind="chart" action="Copy" busy={copying} onChoose={(chart) => void copy(chart.id)} />
      </Stack>
    </Modal>
  );
}
