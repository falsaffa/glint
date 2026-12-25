import { Center, Group, Paper, Stack, Text } from '@mantine/core';
import { Link } from 'react-router';

import { ChartIcon, DashboardIcon, DocumentIcon } from '../../components/icons';
import { isLinkedChart, type FixedValue, type LinkBlock, type LinkTargetKind } from './documentSlice';
import { LinkedChart } from './LinkedChart';

const pages: Record<LinkTargetKind, string> = { chart: 'charts', dashboard: 'dashboards', document: 'documents' };

/**
 * A link to a chart, a dashboard, or another document. A chart the reader can
 * open shows whole. Anything else is a card pointing to it, for more about the
 * topic. A reader who can't open the item isn't told its name.
 */
export function LinkCard({
  block,
  editing = false,
  onValues,
}: {
  block: LinkBlock;
  /** While the document is written, a card is part of the page to move, not a link to follow. */
  editing?: boolean;
  /** While editing: the values chosen for a linked chart's filters. */
  onValues?: (values: FixedValue[]) => void;
}) {
  const { target, targetId, shown } = block;
  if (isLinkedChart(block)) {
    return <LinkedChart block={block} onValues={editing ? onValues : undefined} />;
  }
  if (shown.state !== 'open') {
    const words =
      shown.state === 'deleted' ? `This ${target} was deleted` : `A ${target} you don’t have access to`;
    return (
      <Paper withBorder p="sm">
        <Group gap="sm" wrap="nowrap">
          <Picture kind={target} />
          <Text size="sm" c="dimmed">
            {words}
          </Text>
        </Group>
      </Paper>
    );
  }
  const inside = (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <Picture kind={target} />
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

function Picture({ kind }: { kind: LinkTargetKind }) {
  return (
    <Center w={48} h={48} style={{ flexShrink: 0 }} c="dimmed">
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
