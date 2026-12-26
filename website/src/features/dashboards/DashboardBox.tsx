import { ActionIcon, Anchor, Box, Center, Group, Loader, Paper, Text, Tooltip } from '@mantine/core';
import { useMemo } from 'react';
import { Link } from 'react-router';

import { Chart, ChartProblems } from '../../charts/Chart';
import type { ChartConfig } from '../../charts/config';
import { upgradeConfig } from '../../charts/upgrade';
import { validateConfig, type Checked } from '../../charts/validate';
import { Callout } from '../../components/Callout';
import { DuplicateIcon, PencilIcon, TrashIcon } from '../../components/icons';
import type { ChartRun, DashboardChart } from './dashboardSlice';
import type { Handles } from './DashboardGrid';

/** A saved config, upgraded to the latest version and checked, ready to draw. */
export function openConfig(json: string): Checked<ChartConfig> {
  let stored: unknown;
  try {
    stored = JSON.parse(json);
  } catch {
    return { ok: false, problems: [{ path: [], message: 'The chart config isn’t JSON.' }] };
  }
  const upgraded = upgradeConfig(stored);
  return upgraded.ok
    ? validateConfig(upgraded.value)
    : { ok: false, problems: [{ path: [], message: upgraded.message }] };
}

interface Props {
  chart: DashboardChart;
  run: ChartRun | undefined;
  /** Why the user doesn't get to see it, in its place. */
  hidden?: string;
  /** Where its title goes, to open it in the chart editor, outside edit mode. */
  to?: string;
  /** In edit mode: the handles that move and resize it, and what its buttons do. */
  editing?: {
    handles: Handles | null;
    /** None if the user can't change it. */
    onEdit?: () => void;
    onDuplicate: () => void;
    /** Why it can't be duplicated, if it can't. */
    duplicateBlocked: string | null;
    onRemove: () => void;
    /** The dashboard filters linked to its filters, by name. */
    linkedTo: string[];
  };
}

/** One chart on a dashboard: its title, its description, and the chart, or why it isn't there. */
export function DashboardBox({ chart, run, hidden, to, editing }: Props) {
  const handles = editing?.handles;
  const config = useMemo(() => openConfig(chart.config), [chart.config]);
  return (
    <Paper
      component="section"
      aria-label={chart.title}
      withBorder
      p="sm"
      h="100%"
      // Picked up, it floats over the others until it's dropped.
      className={handles ? 'glint-lift glint-card' : undefined}
      data-lift={handles?.dragging ? 'floating' : undefined}
      style={{
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
        ...(editing && { borderStyle: 'dashed' }),
      }}
    >
      <Group gap={4} wrap="nowrap">
        {handles && (
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label={`Move ${chart.title}`}
            title="Drag to move, or use the arrow keys"
            {...handles.move}
          >
            ⠿
          </ActionIcon>
        )}
        <Text fw={600} size="sm" truncate="end" title={chart.title} flex={1}>
          {to ? (
            // A title first, in the text's color, and a link on hover.
            <Anchor component={Link} to={to} c="inherit" underline="hover" inherit>
              {chart.title}
            </Anchor>
          ) : (
            chart.title
          )}
        </Text>
        {editing && (
          <Group gap={2} wrap="nowrap">
            {editing.onEdit && (
              <Tooltip label="Edit chart" withinPortal>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-label={`Edit ${chart.title}`}
                  onClick={editing.onEdit}
                >
                  <PencilIcon size={14} />
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label={editing.duplicateBlocked ?? 'Duplicate'} withinPortal>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={`Duplicate ${chart.title}`}
                aria-disabled={editing.duplicateBlocked !== null || undefined}
                data-disabled={editing.duplicateBlocked !== null || undefined}
                onClick={() => editing.duplicateBlocked === null && editing.onDuplicate()}
              >
                <DuplicateIcon size={14} />
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Remove" withinPortal>
              <ActionIcon
                variant="subtle"
                color="red"
                size="sm"
                aria-label={`Remove ${chart.title}`}
                onClick={editing.onRemove}
              >
                <TrashIcon size={14} />
              </ActionIcon>
            </Tooltip>
          </Group>
        )}
      </Group>
      {chart.description && (
        <Tooltip label={chart.description} multiline maw={360} openDelay={300} withinPortal>
          <Text size="xs" c="dimmed" lineClamp={2}>
            {chart.description}
          </Text>
        </Tooltip>
      )}
      {editing && editing.linkedTo.length > 0 && (
        <Text size="xs" c="var(--mantine-color-anchor)" truncate="end" title={`Linked to ${editing.linkedTo.join(', ')}`}>
          Linked to {editing.linkedTo.join(', ')}
        </Text>
      )}
      {/* The chart takes the rest of the box, whatever the box's size. */}
      <Box pos="relative" flex={1} mt="xs" mih={0}>
        <Box pos="absolute" inset={0}>
          {hidden ? (
            <Center h="100%">
              <Text size="sm" c="dimmed" ta="center">
                {hidden}
              </Text>
            </Center>
          ) : (
            <ChartBody
              title={chart.title}
              config={config}
              run={run}
              connectionId={chart.connectionId}
              noDatabase="This chart’s database connection was deleted. Edit the dashboard to choose another."
            />
          )}
        </Box>
      </Box>
      {handles && (
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={`Resize ${chart.title}`}
          title="Drag to resize, or use the arrow keys"
          pos="absolute"
          right={2}
          bottom={2}
          {...handles.resize}
        >
          ◢
        </ActionIcon>
      )}
    </Paper>
  );
}

interface BodyProps {
  title: string;
  config: Checked<ChartConfig>;
  run: ChartRun | undefined;
  connectionId: string | null;
  /** What to say if its connection was deleted. */
  noDatabase: string;
}

/** A saved chart as its run stands: loading, the chart, an error, no rows, or no database. */
export function ChartBody({ title, config, run, connectionId, noDatabase }: BodyProps) {
  if (!config.ok) {
    return <ChartProblems problems={config.problems} />;
  }
  if (connectionId === null) {
    return (
      <Callout kind="error" p="xs" title="No database">
        <Text size="sm">{noDatabase}</Text>
      </Callout>
    );
  }
  if (!run || run.kind === 'waiting' || run.kind === 'running') {
    return (
      <Center h="100%">
        <Loader size="sm" aria-label={`Loading ${title}`} />
      </Center>
    );
  }
  if (run.kind === 'failure') {
    return (
      <Callout kind="error" p="xs" title="This chart’s query failed">
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          {run.message}
        </Text>
      </Callout>
    );
  }
  if (run.result.rows.length === 0) {
    return (
      <Center h="100%">
        <Text size="sm" c="dimmed">
          The query returned no rows.
        </Text>
      </Center>
    );
  }
  return <Chart config={config.value} data={run.result} height="fill" minHeight={0} />;
}
