import { Anchor, Box, Center, Group, Paper, Stack, Text } from '@mantine/core';
import type { MouseEvent, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';

import { ChartIcon, DashboardIcon, DocumentIcon } from '../../components/icons';
import { isLinkedChart, type FixedValue, type LinkBlock, type LinkTargetKind } from './documentSlice';
import { FigureCaption, openBelow } from './FigureCaption';
import { LinkedChart } from './LinkedChart';

const pages: Record<LinkTargetKind, string> = { chart: 'charts', dashboard: 'dashboards', document: 'documents' };

/**
 * A link to a chart, a dashboard, or another document. A chart the reader can
 * open shows whole. Anything else is a card pointing to it, for more about the
 * topic. A reader who can't open the item isn't told its name. Its caption,
 * the document's own words, is inside its border, below it.
 */
export function LinkCard({
  block,
  editing = false,
  onValues,
  caption,
}: {
  block: LinkBlock;
  /** While the document is written, a card is part of the page to move, not a link to follow. */
  editing?: boolean;
  /** While editing: the values chosen for a linked chart's filters. */
  onValues?: (values: FixedValue[]) => void;
  /** While editing: the editor for its caption, or null while it has none. Reading, the caption shows as written. */
  caption?: ReactNode;
}) {
  const navigate = useNavigate();
  const { target, targetId, shown } = block;
  const captioned = caption === undefined ? block.caption !== '' : caption !== null;
  const below = captioned ? (
    <FigureCaption text={block.caption} paddedAbove>
      {caption ?? undefined}
    </FigureCaption>
  ) : null;
  if (isLinkedChart(block)) {
    return <LinkedChart block={block} onValues={editing ? onValues : undefined} caption={below} />;
  }
  const frame = captioned ? openBelow : undefined;
  const withCaption = (card: ReactNode, opens?: string) =>
    below ? (
      <Box
        component="figure"
        m={0}
        data-captioned
        className={opens ? 'glint-lift glint-card glint-lift-card' : undefined}
        // The card and its caption are one piece, which opens the item, unless the click is on a link in the caption.
        onClick={
          opens
            ? (event: MouseEvent) => {
                if (!(event.target as Element).closest('a, button')) {
                  void navigate(opens);
                }
              }
            : undefined
        }
      >
        {card}
        {below}
      </Box>
    ) : (
      card
    );
  if (shown.state !== 'open') {
    const words =
      shown.state === 'deleted' ? `This ${target} was deleted` : `A ${target} you don’t have access to`;
    return withCaption(
      <Paper withBorder p="sm" style={frame}>
        <Group gap="sm" wrap="nowrap">
          <Picture kind={target} />
          <Text size="sm" c="dimmed">
            {words}
          </Text>
        </Group>
      </Paper>,
    );
  }
  const to = `/${pages[target]}/${targetId}`;
  const inside = (name: ReactNode) => (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <Picture kind={target} />
      <Stack gap={2} miw={0}>
        {name}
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
  const name = (
    <Text fw={500} truncate="end">
      {shown.name}
    </Text>
  );
  if (editing) {
    return withCaption(
      <Paper withBorder p="sm" style={frame}>
        {inside(name)}
      </Paper>,
    );
  }
  if (below) {
    // The name is the link that the keyboard reaches, and the whole card opens the item too.
    return withCaption(
      <Paper withBorder p="sm" style={frame}>
        {inside(
          <Anchor component={Link} to={to} fw={500} truncate="end" className="glint-lift-card-name">
            {shown.name}
          </Anchor>,
        )}
      </Paper>,
      to,
    );
  }
  return (
    <Paper
      component={Link}
      to={to}
      withBorder
      p="sm"
      className="glint-lift glint-card"
      display="block"
      c="inherit"
      td="none"
    >
      {inside(name)}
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
