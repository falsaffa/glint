import { Button, Group, Loader, Text, Title, Tooltip } from '@mantine/core';
import { useEffect, useMemo, useState, type ComponentType } from 'react';

import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import type { FilterChoice } from '../filters/value';
import { Workspace } from '../query/QueryPage';
import { connectionChanged, metricChartOpened, newChartStarted, type ChartFilter } from '../query/querySlice';
import { draftFromStored, readyToSave } from '../query/saving';

/** What an entry keeps of a chart. */
export interface EntryChart {
  connectionId: string;
  sql: string;
  config: string;
  filters: ChartFilter[];
}

/** One with a name of its own, as those on a dashboard have. */
export interface NamedChart extends EntryChart {
  title: string;
  description: string;
}

/** What the editor gives back: also the values its filters have there, which only a document keeps. */
export interface UsedChart extends NamedChart {
  values: Record<string, FilterChoice>;
}

/** Why the entry can't take the chart yet, if it can't. */
function blockedBy(state: RootState, taken: string[], named: boolean): string | null {
  const { query } = state;
  if (named && !query.name.trim()) {
    return 'Give the chart a title first.';
  }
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
  /** What the chart is for, in place of a name. Without it, the chart has a name and description of its own. */
  title?: string;
  /** Null for a new one, which starts on the given connection. */
  chart: (EntryChart & Partial<UsedChart>) | null;
  startsOn: string;
  connections: Connection[];
  /** Connections that have another of the metric's charts. */
  taken?: string[];
  /** Shown under the filter bar, as Workspace does. */
  underFilters?: ComponentType<{ onChange: () => void }>;
  /** Takes the chart. Its title and description are empty if it has none of its own. */
  onUse: (chart: UsedChart) => void;
  onCancel: () => void;
}

const none: string[] = [];

/** One of an entry's charts in the chart editor, in the place of the entry's form, which keeps it until it's saved. */
export function EntryChartEditor({ title, connections, taken = none, underFilters, onUse, onCancel, ...props }: Props) {
  // Only what it opens with counts. Opening it again, such as when the form around it
  // draws again, would lose what has been changed since.
  const [{ chart, startsOn }] = useState(props);
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const named = title === undefined;
  const connectionId = useAppSelector((s) => s.query.connectionId);
  const blocked = useAppSelector((s) => blockedBy(s, taken, named));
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
        name: chart?.title,
        description: chart?.description,
        values: chart?.values,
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
    if (blockedBy(state, taken, named) || !ready.ok) {
      return;
    }
    const { query } = state;
    onUse({
      title: query.name.trim(),
      description: query.description.trim(),
      connectionId: query.connectionId!,
      sql: query.sql,
      config: ready.input.config ?? '',
      filters: query.filters.list.map((f) => ({ ...f, name: f.name.trim() })),
      values: query.filters.values,
    });
  };
  return (
    <Workspace
      connection={connections.find((c) => c.id === connectionId) ?? null}
      connections={connections}
      onConnectionChange={(id) => dispatch(connectionChanged(id))}
      underFilters={underFilters}
      title={
        named ? undefined : (
          <Title order={3} size="h4" lineClamp={1}>
            {title}
          </Title>
        )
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
