import { Button, Group, Loader, Text, Title, Tooltip } from '@mantine/core';
import { useEffect, useMemo } from 'react';

import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import { Workspace } from '../query/QueryPage';
import { connectionChanged, metricChartOpened, newChartStarted } from '../query/querySlice';
import { draftFromStored, readyToSave } from '../query/saving';
import type { ChartDraft } from './draft';

/** Why the metric can't take the chart yet, if it can't. */
function blockedBy(state: RootState, taken: string[]): string | null {
  const { query } = state;
  if (query.connectionId && taken.includes(query.connectionId)) {
    return 'The metric already has a chart for this connection. Choose another.';
  }
  const ready = readyToSave(state, query.connectionId);
  if (!ready.ok) {
    return ready.reason;
  }
  const { outcome } = query;
  if (!query.connectionId || outcome?.kind !== 'result' || outcome.sql !== query.sql || query.ranOn !== query.connectionId) {
    return 'Run the query first, to check that it works.';
  }
  return null;
}

interface Props {
  metric: string;
  /** Null for a new one, which starts on the given connection. */
  chart: ChartDraft | null;
  startsOn: string;
  connections: Connection[];
  /** Connections that have another of the metric's charts. */
  taken: string[];
  onUse: (chart: Omit<ChartDraft, 'key' | 'addsUp'>) => void;
  onCancel: () => void;
}

/** One of a metric's charts in the chart editor, in the place of the metric's form, which keeps it until it's saved. */
export function MetricChartEditor({ metric, chart, startsOn, connections, taken, onUse, onCancel }: Props) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const connectionId = useAppSelector((s) => s.query.connectionId);
  const blocked = useAppSelector((s) => blockedBy(s, taken));
  const stored = useMemo(() => (chart ? draftFromStored(chart.config) : null), [chart]);
  const problem = stored?.ok === false ? stored.message : null;
  // Until then, the editor has what the Query page left in it.
  const opened = useAppSelector((s) => s.query.forMetric);

  useEffect(() => {
    if (stored?.ok === false) {
      return;
    }
    dispatch(
      metricChartOpened({
        connectionId: chart?.connectionId || startsOn,
        sql: chart?.sql ?? '',
        draft: stored?.draft ?? null,
        filters: chart?.filters ?? [],
      }),
    );
    // The editor is shared with the Query page, which starts empty after this.
    return () => {
      dispatch(newChartStarted());
    };
  }, [chart, stored, startsOn, dispatch]);

  if (problem) {
    return (
      <Callout kind="error" title="This chart can’t be opened" maw={560}>
        <Text size="sm">{problem}</Text>
        <Button variant="default" size="xs" mt="sm" onClick={onCancel}>
          Back
        </Button>
      </Callout>
    );
  }
  if (!opened) {
    return <Loader aria-label="Opening the chart" />;
  }
  const use = () => {
    const state = store.getState();
    const ready = readyToSave(state, state.query.connectionId);
    if (blockedBy(state, taken) || !ready.ok) {
      return;
    }
    const { query } = state;
    onUse({
      connectionId: query.connectionId!,
      sql: query.sql,
      config: ready.input.config ?? '',
      filters: query.filters.list.map((f) => ({ ...f, name: f.name.trim() })),
    });
  };
  return (
    <Workspace
      connection={connections.find((c) => c.id === connectionId) ?? null}
      connections={connections}
      onConnectionChange={(id) => dispatch(connectionChanged(id))}
      title={
        <Title order={3} size="h4" lineClamp={1}>
          {metric.trim() ? `Chart for ${metric.trim()}` : 'Chart for the metric'}
        </Title>
      }
      dashboardControls={
        <Group gap="xs" wrap="nowrap">
          <Button variant="default" onClick={onCancel}>
            Cancel
          </Button>
          <Tooltip label={blocked} disabled={!blocked}>
            {/* Looks disabled but still takes the pointer, so the tooltip says why. */}
            <Button data-disabled={blocked !== null || undefined} aria-disabled={blocked !== null} onClick={use}>
              Use this chart
            </Button>
          </Tooltip>
        </Group>
      }
    />
  );
}
