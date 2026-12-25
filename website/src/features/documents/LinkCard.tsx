import { Box, Center, Group, Paper, Stack, Text } from '@mantine/core';
import { Link } from 'react-router';

import { usePictureColors } from '../../charts/form/ChartTypePicker';
import { ChartPicture, type PictureType } from '../../components/chartPictures';
import { ChartIcon, DashboardIcon, DocumentIcon } from '../../components/icons';
import type { Block, LinkTargetKind } from './documentSlice';

const pages: Record<LinkTargetKind, string> = { chart: 'charts', dashboard: 'dashboards', document: 'documents' };

const pictured: PictureType[] = [
  'series',
  'number',
  'pie',
  'treemap',
  'scatter',
  'distribution',
  'funnel',
  'ab-test',
  'matrix',
  'table',
];

/**
 * A card pointing to a chart, a dashboard, or another document, for more about
 * the topic. A chart's card shows a picture of its type, never its data, so it
 * isn't mistaken for part of the document. A reader who can't open the item
 * isn't told its name.
 */
export function LinkCard({
  block,
  editing = false,
}: {
  block: Extract<Block, { kind: 'link' }>;
  /** While the document is written, a card is part of the page to move, not a link to follow. */
  editing?: boolean;
}) {
  const { target, targetId, shown } = block;
  if (shown.state !== 'open') {
    const words =
      shown.state === 'deleted' ? `This ${target} was deleted` : `A ${target} you don’t have access to`;
    return (
      <Paper withBorder p="sm">
        <Group gap="sm" wrap="nowrap">
          <Picture kind={target} chartType="" />
          <Text size="sm" c="dimmed">
            {words}
          </Text>
        </Group>
      </Paper>
    );
  }
  const inside = (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <Picture kind={target} chartType={shown.chartType} />
      <Stack gap={2} miw={0}>
        <Text fw={500} truncate="end">
          {shown.name}
        </Text>
        {shown.folderName && (
          <Text size="xs" c="dimmed" truncate="end">
            In {shown.folderName}
          </Text>
        )}
        {shown.description && (
          <Text size="sm" c="dimmed" lineClamp={2}>
            {shown.description}
          </Text>
        )}
      </Stack>
    </Group>
  );
  if (editing) {
    return (
      <Paper withBorder p="sm">
        {inside}
      </Paper>
    );
  }
  return (
    <Paper
      component={Link}
      to={`/${pages[target]}/${targetId}`}
      withBorder
      p="sm"
      className="glint-lift glint-card"
      display="block"
      c="inherit"
      td="none"
    >
      {inside}
    </Paper>
  );
}

function Picture({ kind, chartType }: { kind: LinkTargetKind; chartType: string }) {
  const colors = usePictureColors();
  if (kind === 'chart' && pictured.includes(chartType as PictureType)) {
    return (
      <Box style={{ flexShrink: 0 }} data-testid="link-picture">
        <ChartPicture type={chartType as PictureType} colors={colors} width={72} />
      </Box>
    );
  }
  return (
    <Center w={72} h={48} style={{ flexShrink: 0 }} c="dimmed">
      {kind === 'dashboard' ? (
        <DashboardIcon size={24} />
      ) : kind === 'document' ? (
        <DocumentIcon size={24} />
      ) : (
        <ChartIcon size={24} />
      )}
    </Center>
  );
}
