import { Grid, Loader, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { FolderTree } from './FolderTree';
import { myFolderOf } from './tree';
import { chartKind, useCharts, type ChartRow } from './useCharts';
import { useFolders } from './useFolders';
import { Callout } from '../../components/Callout';

const kindWords = {
  chart: { group: 'Charts', loading: 'Loading charts', none: 'There are no charts in this folder.' },
  dashboard: { group: 'Dashboards', loading: 'Loading dashboards', none: 'There are no dashboards in this folder.' },
  document: { group: 'Documents', loading: 'Loading documents', none: 'There are no documents in this folder.' },
} as const;

/**
 * The folders beside what's in the chosen one, of one kind, to choose an item
 * from, such as a saved chart to copy. It starts at the person's own folder.
 */
export function FolderItems({
  kind,
  action,
  busy,
  onChoose,
}: {
  kind: keyof typeof kindWords;
  /** What choosing an item does, said beside each, such as "Copy". */
  action: string;
  /** The item being dealt with, if one is: while it is, no other can be chosen. */
  busy: string | null;
  onChoose: (item: ChartRow) => void;
}) {
  const { items, error } = useFolders();
  const [chosen, setChosen] = useState<string | null>(null);
  const folderId = chosen ?? (items ? (myFolderOf(items)?.id ?? null) : null);
  // A folder shown only on the way to others has nothing of its own to show.
  const pathOnly = items?.find((folder) => folder.id === folderId)?.access === 'none';
  const contents = useCharts(pathOnly ? undefined : (folderId ?? undefined));
  const found = contents.charts?.filter((item) => item.kind === kind) ?? null;
  const words = kindWords[kind];

  if (items === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader size="sm" aria-label="Loading folders" />;
  }
  return (
    <Grid>
      <Grid.Col span={5}>
        <ScrollArea.Autosize mah={360} type="auto">
          <FolderTree folders={items} selected={folderId} onSelect={setChosen} />
        </ScrollArea.Autosize>
      </Grid.Col>
      <Grid.Col span={7}>
        <ScrollArea.Autosize mah={360} type="auto">
          {contents.error && <Callout kind="error">{contents.error}</Callout>}
          {pathOnly && (
            <Text size="sm" c="dimmed">
              Only folders inside this one are shared with you.
            </Text>
          )}
          {found === null && !contents.error && !pathOnly && <Loader size="sm" aria-label={words.loading} />}
          {found?.length === 0 && (
            <Text size="sm" c="dimmed">
              {words.none}
            </Text>
          )}
          <Stack gap={2} role="group" aria-label={words.group}>
            {found?.map((item) => (
              <NavLink
                key={item.id}
                component="button"
                label={item.name}
                description={
                  kind === 'chart'
                    ? chartKind(item.type)
                    : `${item.chartCount} ${item.chartCount === 1 ? 'chart' : 'charts'}`
                }
                disabled={busy !== null}
                rightSection={busy === item.id ? <Loader size="xs" /> : action}
                onClick={() => onChoose(item)}
              />
            ))}
          </Stack>
        </ScrollArea.Autosize>
      </Grid.Col>
    </Grid>
  );
}
