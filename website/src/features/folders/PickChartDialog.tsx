import { Alert, Grid, Loader, Modal, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { FolderTree } from './FolderTree';
import { myFolderOf } from './tree';
import { chartKind, useCharts } from './useCharts';
import { useFolders } from './useFolders';

interface Props {
  title: string;
  /** What picking a chart does with it. */
  about: string;
  /** Copies the chart. It returns why it couldn't, or null once it's done. */
  onPick: (chartId: string) => Promise<string | null>;
  onClose: () => void;
}

/** Picks a saved chart to copy, from any folder the user can see. */
export function PickChartDialog({ title, about, onPick, onClose }: Props) {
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
    const problem = await onPick(id);
    setCopying(null);
    if (problem) {
      setFailure(problem);
    } else {
      onClose();
    }
  };

  return (
    <Modal opened onClose={onClose} title={title} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          {about}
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
