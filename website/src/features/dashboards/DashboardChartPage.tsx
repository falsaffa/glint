import { ActionIcon, Alert, Button, Card, Group, Loader, Stack, Text, Tooltip } from '@mantine/core';
import { useEffect, useMemo } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';

import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import { AddConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { Workspace } from '../query/QueryPage';
import { connectionChanged, dashboardChartOpened, editorSnapshot, newChartStarted } from '../query/querySlice';
import { draftFromStored, readyToSave } from '../query/saving';
import { chartChangedInEditor, runUnsavedChart } from './dashboardSlice';
import { DashboardLeaveGuard } from './DashboardLeaveGuard';
import type { GridBox } from './layout';

/** Why Done can't take the chart back to the dashboard yet, if it can't. */
function doneBlocked(state: RootState): string | null {
  const { query } = state;
  if (!query.name.trim()) {
    return 'Give the chart a title first.';
  }
  const ready = readyToSave(state, query.connectionId);
  if (!ready.ok) {
    return ready.reason;
  }
  // The dashboard shows the results with the chart, so they must be the SQL's own.
  const { outcome } = query;
  if (
    !query.connectionId ||
    outcome?.kind !== 'result' ||
    outcome.sql !== query.sql ||
    query.ranOn !== query.connectionId
  ) {
    return 'Run the query first, so the dashboard shows what it returns now.';
  }
  return null;
}

/** Whether the chart in the editor differs from when it opened. */
export const editorChanged = ({ query }: RootState) =>
  query.editing !== null && editorSnapshot(query) !== query.editing.original;

/**
 * One of a dashboard's charts in the chart editor, at /dashboards/{id}/charts/{chart id},
 * or a new one at /dashboards/{id}/charts/new. Done takes it back to the
 * dashboard's draft, which saves it with everything else.
 */
export function DashboardChartPage() {
  const { dashboardId = '', chartId = '' } = useParams();
  const isNew = chartId === 'new';
  /** Where a new chart goes, if it was added from the grid. */
  const box = (useLocation().state as { box?: GridBox } | null)?.box ?? null;
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const navigate = useNavigate();
  const draft = useAppSelector((s) => (s.dashboard.id === dashboardId ? s.dashboard.draft : null));
  const editing = useAppSelector((s) => s.query.editing);
  const connectionId = useAppSelector((s) => s.query.connectionId);
  const blocked = useAppSelector(doneBlocked);
  const { items, error } = useConnections();

  const chart = isNew ? null : (draft?.charts.find((c) => c.id === chartId) ?? null);
  const open = editing?.dashboardId === dashboardId && editing.chartId === (isNew ? null : chartId);
  const config = chart?.config;
  const problem = useMemo(() => (config === undefined ? null : draftFromStored(config)), [config]);

  // Puts the chart in the editor once, with the results the dashboard has for it.
  useEffect(() => {
    if (open || !draft || items === null || (!isNew && !chart) || problem?.ok === false) {
      return;
    }
    const run = chart ? store.getState().dashboard.runs[chart.id] : undefined;
    dispatch(
      dashboardChartOpened({
        dashboardId,
        chartId: isNew ? null : chartId,
        name: chart?.title ?? '',
        description: chart?.description ?? '',
        // A new chart starts on the first database.
        connectionId: chart ? chart.connectionId : (items[0]?.id ?? null),
        sql: chart?.sql ?? '',
        draft: problem?.ok ? problem.draft : null,
        result: run?.kind === 'result' ? run.result : null,
        filters: chart?.filters ?? [],
      }),
    );
  }, [open, draft, items, isNew, chart, problem, chartId, dashboardId, store, dispatch]);

  const back = () => {
    void navigate(`/dashboards/${dashboardId}`);
    dispatch(newChartStarted());
  };
  const done = () => {
    const state = store.getState();
    const ready = readyToSave(state, state.query.connectionId);
    const { query } = state;
    if (doneBlocked(state) || !ready.ok || query.outcome?.kind !== 'result') {
      return;
    }
    // A result with values chosen for its filters isn't the chart as the dashboard shows it, so it runs again.
    const filtered = Object.keys(query.filters.values).length > 0;
    const changed = dispatch(
      chartChangedInEditor(
        isNew ? null : chartId,
        {
          title: query.name.trim(),
          description: query.description.trim(),
          connectionId: query.connectionId,
          sql: query.sql,
          config: ready.input.config ?? '',
          filters: query.filters.list.map((f) => ({ ...f, name: f.name.trim() })),
        },
        filtered ? null : query.outcome.result,
        box,
      ),
    );
    if (filtered) {
      void dispatch(runUnsavedChart(changed.payload.id));
    }
    back();
  };

  if (!draft) {
    return (
      <Alert color="yellow" title="This chart is changed by editing its dashboard" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">Open the dashboard and choose Edit to change its charts.</Text>
          <Button component={Link} to={`/dashboards/${dashboardId}`} variant="default" size="xs">
            Open the dashboard
          </Button>
        </Stack>
      </Alert>
    );
  }
  if (!isNew && !chart) {
    return (
      <Alert color="yellow" title="This chart isn’t on the dashboard any more" maw={560}>
        <Button component={Link} to={`/dashboards/${dashboardId}`} variant="default" size="xs">
          Back to the dashboard
        </Button>
      </Alert>
    );
  }
  if (problem && !problem.ok) {
    return (
      <Alert color="red" title="This chart can’t be opened" maw={560}>
        {problem.message}
      </Alert>
    );
  }
  if (items === null || !open) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Opening the chart" />;
  }
  const locked = chart?.canQuery === false && chart.connectionId !== null;
  // A new chart needs a database the user can query.
  if (items.length === 0 && !locked) {
    return (
      <Card withBorder maw={560}>
        <Stack align="flex-start">
          <Text>Connect a Postgres database to make a chart.</Text>
          <AddConnection />
        </Stack>
      </Card>
    );
  }
  return (
    <>
      <DashboardLeaveGuard dashboardId={dashboardId} alsoChanged={editorChanged} />
      <Workspace
        connection={items.find((c) => c.id === connectionId) ?? null}
        connections={items}
        onConnectionChange={(id) => dispatch(connectionChanged(id))}
        locked={locked}
        above={
          <Group gap={6} wrap="nowrap" mb={-6}>
            <Tooltip label="Back to the dashboard">
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Back to the dashboard" onClick={back}>
                <span aria-hidden>←</span>
              </ActionIcon>
            </Tooltip>
            <Text size="sm" c="dimmed" truncate>
              Editing dashboard: {draft.name.trim() || 'Untitled dashboard'}
            </Text>
          </Group>
        }
        dashboardControls={
          <Group gap="xs" wrap="nowrap">
            <Button variant="default" onClick={back}>
              Cancel
            </Button>
            <Tooltip label={blocked} disabled={!blocked}>
              {/* Looks disabled but still takes the pointer, so the tooltip says why. */}
              <Button data-disabled={blocked !== null || undefined} aria-disabled={blocked !== null} onClick={done}>
                Done
              </Button>
            </Tooltip>
          </Group>
        }
      />
    </>
  );
}
