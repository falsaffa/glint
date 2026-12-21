import { ActionIcon, Alert, Box, Center, Group, Loader, Menu, Paper, Text, Tooltip } from '@mantine/core';
import { useMemo } from 'react';

import { Chart, ChartProblems } from '../../charts/Chart';
import type { ChartConfig } from '../../charts/config';
import { upgradeConfig } from '../../charts/upgrade';
import { validateConfig, type Checked } from '../../charts/validate';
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
  /** In edit mode: the handles that move and resize it, and what its menu does. */
  editing?: {
    handles: Handles | null;
    onEdit: () => void;
    onDuplicate: () => void;
    onRemove: () => void;
  };
}

/** One chart on a dashboard: its title, its description, and the chart, or why it isn't there. */
export function DashboardBox({ chart, run, editing }: Props) {
  const handles = editing?.handles;
  const config = useMemo(() => openConfig(chart.config), [chart.config]);
  return (
    <Paper
      component="section"
      aria-label={chart.title}
      withBorder
      p="sm"
      h="100%"
      shadow={handles?.dragging ? 'md' : undefined}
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
          {chart.title}
        </Text>
        {editing && (
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Actions for ${chart.title}`}>
                ⋯
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={editing.onEdit}>Edit chart</Menu.Item>
              <Menu.Item onClick={editing.onDuplicate}>Duplicate</Menu.Item>
              <Menu.Item color="red" onClick={editing.onRemove}>
                Remove
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>
      {chart.description && (
        <Tooltip label={chart.description} multiline maw={360} openDelay={300} withinPortal>
          <Text size="xs" c="dimmed" lineClamp={2}>
            {chart.description}
          </Text>
        </Tooltip>
      )}
      {/* The chart takes the rest of the box, whatever the box's size. */}
      <Box pos="relative" flex={1} mt="xs" mih={0}>
        <Box pos="absolute" inset={0}>
          <Body title={chart.title} config={config} run={run} hasDatabase={chart.connectionId !== null} />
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
  hasDatabase: boolean;
}

function Body({ title, config, run, hasDatabase }: BodyProps) {
  if (!config.ok) {
    return <ChartProblems problems={config.problems} />;
  }
  if (!hasDatabase) {
    return (
      <Alert color="yellow" p="xs" title="No database">
        <Text size="sm">This chart’s database connection was deleted. Edit the dashboard to choose another.</Text>
      </Alert>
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
      <Alert color="red" p="xs" title="This chart’s query failed">
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          {run.message}
        </Text>
      </Alert>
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
