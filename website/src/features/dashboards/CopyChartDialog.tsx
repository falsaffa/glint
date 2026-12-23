import { Alert, Grid, Loader, Modal, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { useAppDispatch } from '../../store';
import { FolderTree } from '../folders/FolderTree';
import { myFolderOf } from '../folders/tree';
import { chartKind, useCharts } from '../folders/useCharts';
import { useFolders } from '../folders/useFolders';
import { copySavedChart } from './dashboardSlice';
import type { GridBox } from './layout';

/**
 * Picks a saved chart to copy into the dashboard. The copy is the dashboard's
 * own: changing it, or the saved chart, never changes the other. It goes in the
 * given box of the grid, or at the bottom.
 */
export function CopyChartDialog({ box, onClose }: { box: GridBox | null; onClose: () => void }) {
  const dispatch = useAppDispatch();
  const { items, error } = useFolders();
  const [chosen, setChosen] = useState<string | null>(null);
  const folderId = chosen ?? (items ? (myFolderOf(items)?.id ?? null) : null);
  // A folder shown only on the way to others has nothing of its own to show.
  const pathOnly = items?.find((folder) => folder.id === folderId)?.access === 'none';
  const contents = useCharts(pathOnly ? undefined : (folderId ?? undefined));
  const [copying, setCopying] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const charts = contents.charts?.filter((item) => item.kind === 'chart') ?? null;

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
        {items === null ? (
          error ? (
            <Alert color="red">{error}</Alert>
          ) : (
            <Loader size="sm" aria-label="Loading folders" />
          )
        ) : (
          <Grid>
            <Grid.Col span={5}>
              <ScrollArea.Autosize mah={360} type="auto">
                <FolderTree folders={items} selected={folderId} onSelect={setChosen} />
              </ScrollArea.Autosize>
            </Grid.Col>
            <Grid.Col span={7}>
              <ScrollArea.Autosize mah={360} type="auto">
                {contents.error && <Alert color="red">{contents.error}</Alert>}
                {pathOnly && (
                  <Text size="sm" c="dimmed">
                    Only folders inside this one are shared with you.
                  </Text>
                )}
                {charts === null && !contents.error && !pathOnly && <Loader size="sm" aria-label="Loading charts" />}
                {charts?.length === 0 && (
                  <Text size="sm" c="dimmed">
                    There are no charts in this folder.
                  </Text>
                )}
                <Stack gap={2} role="group" aria-label="Charts">
                  {charts?.map((chart) => (
                    <NavLink
                      key={chart.id}
                      component="button"
                      label={chart.name}
                      description={chartKind(chart.type)}
                      disabled={copying !== null}
                      rightSection={copying === chart.id ? <Loader size="xs" /> : 'Copy'}
                      onClick={() => void copy(chart.id)}
                    />
                  ))}
                </Stack>
              </ScrollArea.Autosize>
            </Grid.Col>
          </Grid>
        )}
      </Stack>
    </Modal>
  );
}
