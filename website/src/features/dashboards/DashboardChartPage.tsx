import { ActionIcon, Button, Card, Group, Loader, Stack, Text, Tooltip } from '@mantine/core';
import { useEffect, useMemo } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';

import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore, type RootState } from '../../store';
import { AddConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { useRole } from '../session/useRole';
import { Workspace } from '../query/QueryPage';
import { connectionChanged, editorSnapshot, newChartStarted, ownedChartOpened } from '../query/querySlice';
import { draftFromStored, readyToSave } from '../query/saving';
import type { FilterChoice } from '../filters/value';
import {
  chartChangedInEditor,
  currentValue,
  openDashboard,
  runCharts,
  runUnsavedChart,
  type Dashboard,
} from './dashboardSlice';
import { DashboardLeaveGuard } from './DashboardLeaveGuard';
import { OpenedChartControls } from './OpenedChartControls';
import type { GridBox } from './layout';

/** Why Done can't take the chart back to its dashboard or document yet, if it can't. */
export function doneBlocked(state: RootState, owner: 'dashboard' | 'document' = 'dashboard'): string | null {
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
    return `Run the query first, so the ${owner} shows what it returns now.`;
  }
  return null;
}

/** Whether the chart in the editor differs from when it opened. */
export const editorChanged = ({ query }: RootState) =>
  query.editing !== null && editorSnapshot(query) !== query.editing.original;

/** The values the dashboard's filters give a chart's own filters, through their links. */
function valuesFor(dashboard: Dashboard, values: Record<string, FilterChoice>, chartId: string) {
  const out: Record<string, FilterChoice> = {};
  for (const filter of dashboard.filters) {
    const value = currentValue(filter, values);
    for (const link of filter.links) {
      if (value && link.chartId === chartId) {
        out[link.filterId] = value;
      }
    }
  }
  return out;
}

/**
 * One of a dashboard's charts in the chart editor, at /dashboards/{id}/charts/{chart id},
 * or a new one at /dashboards/{id}/charts/new.
 *
 * In edit mode, Done takes it back to the dashboard's draft, which saves it
 * with everything else. Otherwise it was opened from the dashboard as it's
 * viewed, or from a link, and is saved on its own.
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
  const saved = useAppSelector((s) => (s.dashboard.id === dashboardId ? s.dashboard.saved : null));
  const loadError = useAppSelector((s) => (s.dashboard.id === dashboardId ? s.dashboard.error : null));
  // Without the dashboard's draft, it's opened on its own, from the dashboard as saved.
  const opened = draft === null;
  const source = draft ?? saved;
  const editing = useAppSelector((s) => s.query.editing);
  const connectionId = useAppSelector((s) => s.query.connectionId);
  const blocked = useAppSelector((s) => doneBlocked(s));
  const { items, error } = useConnections();
  const role = useRole();

  const chart = isNew ? null : (source?.charts.find((c) => c.id === chartId) ?? null);
  const run = useAppSelector((s) => (chart ? s.dashboard.runs[chart.id] : undefined));
  const open =
    editing?.owner.kind === 'dashboard' &&
    editing.owner.id === dashboardId &&
    editing.chartId === (isNew ? null : chartId) &&
    editing.opened === opened;
  const config = chart?.config;
  const problem = useMemo(() => (config === undefined ? null : draftFromStored(config)), [config]);

  // An opened chart is the editor's only while it's open, so opening it again starts as the dashboard shows it then.
  useEffect(
    () => () => {
      if (store.getState().query.editing?.opened) {
        dispatch(newChartStarted());
      }
    },
    [store, dispatch],
  );

  // Opened from a link or a reload, the dashboard isn't loaded yet. It isn't
  // cancelled on leaving, so that opening it twice, as StrictMode does, opens it once.
  useEffect(() => {
    const { dashboard } = store.getState();
    if (dashboard.id === dashboardId && (dashboard.draft || dashboard.saved || dashboard.opening)) {
      return;
    }
    void dispatch(openDashboard(dashboardId));
  }, [dashboardId, store, dispatch]);

  // Opened on its own, it shows what the dashboard does, so a chart the dashboard hasn't run yet runs first.
  // Starting it marks it as running, so it isn't cancelled then; its answer is kept with the dashboard's.
  const ranOrRunning = run !== undefined;
  useEffect(() => {
    if (opened && saved && chart?.connectionId && !ranOrRunning) {
      void dispatch(runCharts({ dashboard: saved, only: [chart.id] }));
    }
  }, [opened, saved, chart, ranOrRunning, dispatch]);
  const settled = !opened || !chart?.connectionId || run?.kind === 'result' || run?.kind === 'failure';

  // Puts the chart in the editor once, with the results the dashboard has for it.
  useEffect(() => {
    if (open || !source || items === null || (!isNew && !chart) || problem?.ok === false || !settled) {
      return;
    }
    if (opened && isNew) {
      return;
    }
    const { dashboard } = store.getState();
    const run = chart ? dashboard.runs[chart.id] : undefined;
    dispatch(
      ownedChartOpened({
        owner: { kind: 'dashboard', id: dashboardId },
        chartId: isNew ? null : chartId,
        name: chart?.title ?? '',
        description: chart?.description ?? '',
        // A new chart starts on the first database.
        connectionId: chart ? chart.connectionId : (items[0]?.id ?? null),
        sql: chart?.sql ?? '',
        draft: problem?.ok ? problem.draft : null,
        result: run?.kind === 'result' ? run.result : null,
        filters: chart?.filters ?? [],
        // It starts as the dashboard shows it, with its filters' values.
        values: opened && chart && dashboard.saved ? valuesFor(dashboard.saved, dashboard.values, chart.id) : {},
        opened,
      }),
    );
  }, [open, source, items, isNew, chart, problem, settled, opened, chartId, dashboardId, store, dispatch]);

  const back = () => {
    void navigate(`/dashboards/${dashboardId}`);
    // An opened chart with changes asks first, and leaving clears the editor.
    if (!(opened && editorChanged(store.getState()))) {
      dispatch(newChartStarted());
    }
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

  // The Viewer role never gets a chart's SQL, so has no editor: the dashboard shows all there is.
  if (role === 'viewer') {
    return (
      <Callout kind="info" title="This chart is shown on its dashboard" maw={560}>
        <Button component={Link} to={`/dashboards/${dashboardId}`} variant="default" size="xs">
          Open the dashboard
        </Button>
      </Callout>
    );
  }
  if (isNew && !draft) {
    return (
      <Callout kind="info" title="A chart is added by editing its dashboard" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">Open the dashboard and choose Edit to add a chart.</Text>
          <Button component={Link} to={`/dashboards/${dashboardId}`} variant="default" size="xs">
            Open the dashboard
          </Button>
        </Stack>
      </Callout>
    );
  }
  if (!source) {
    return loadError ? (
      <Callout kind="error" title="The dashboard didn’t open" maw={560}>
        {loadError}
      </Callout>
    ) : (
      <Loader aria-label="Opening the chart" />
    );
  }
  if (!isNew && !chart) {
    return (
      <Callout kind="error" title="This chart isn’t on the dashboard any more" maw={560}>
        <Button component={Link} to={`/dashboards/${dashboardId}`} variant="default" size="xs">
          Back to the dashboard
        </Button>
      </Callout>
    );
  }
  if (problem && !problem.ok) {
    return (
      <Callout kind="error" title="This chart can’t be opened" maw={560}>
        {problem.message}
      </Callout>
    );
  }
  if (items === null || !open) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Opening the chart" />;
  }
  const locked = chart?.canQuery === false && chart.connectionId !== null;
  // A new chart needs a database the user can query.
  if (items.length === 0 && !locked) {
    return (
      <Card withBorder maw={560}>
        <Stack align="flex-start">
          <Text>Connect a database to make a chart.</Text>
          <AddConnection />
        </Stack>
      </Card>
    );
  }
  const above = (
    <Group gap={6} wrap="nowrap" mb={-6}>
      <Tooltip label="Back to the dashboard">
        <ActionIcon variant="subtle" color="gray" size="sm" aria-label="Back to the dashboard" onClick={back}>
          <span aria-hidden>←</span>
        </ActionIcon>
      </Tooltip>
      <Text size="sm" c="dimmed" truncate>
        Editing dashboard: {source.name.trim() || 'Untitled dashboard'}
      </Text>
    </Group>
  );
  if (opened) {
    return (
      <>
        {/* With no draft to keep, going back to the dashboard is leaving too. */}
        <DashboardLeaveGuard
          dashboardId={dashboardId}
          alsoChanged={editorChanged}
          within={`/dashboards/${dashboardId}/charts/${chartId}`}
          what="this chart"
        />
        <Workspace
          connection={items.find((c) => c.id === connectionId) ?? null}
          connections={items}
          onConnectionChange={(id) => dispatch(connectionChanged(id))}
          locked={locked}
          above={
            <Text size="sm" c="dimmed" truncate mb={-6}>
              From the dashboard: {source.name.trim() || 'Untitled dashboard'}
            </Text>
          }
          dashboardControls={
            <OpenedChartControls
              dashboard={source}
              chartId={chartId}
              connectionId={connectionId}
              blocked={blocked}
              locked={locked}
            />
          }
        />
      </>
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
        above={above}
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
