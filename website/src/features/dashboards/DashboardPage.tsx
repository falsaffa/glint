import { Alert, Button, Card, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { useLocation, useParams } from 'react-router';

import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { DashboardBox } from './DashboardBox';
import { DashboardGrid } from './DashboardGrid';
import { openDashboard, runCharts } from './dashboardSlice';

/** A dashboard: its charts on the grid, each run afresh every time it opens. */
export function DashboardPage() {
  const { dashboardId = '' } = useParams();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const state = useAppSelector((s) => s.dashboard);
  const running = useRef<{ abort: () => void } | null>(null);

  const run = () => {
    const saved = store.getState().dashboard.saved;
    running.current?.abort();
    running.current = saved ? dispatch(runCharts(saved)) : null;
  };

  // Each visit, such as from Browse, has a new key, and runs the charts again.
  useEffect(() => {
    const opening = dispatch(openDashboard(dashboardId));
    void opening.then((action) => {
      if (openDashboard.fulfilled.match(action)) {
        run();
      }
    });
    return () => {
      opening.abort();
      running.current?.abort();
      running.current = null;
    };
    // `run` reads the store when it's called, so it needn't be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboardId, location.key, dispatch]);

  const dashboard = state.id === dashboardId ? state.saved : null;
  if (state.id === dashboardId && state.error) {
    return (
      <Alert color="red" title="This dashboard can’t be opened">
        {state.error}
      </Alert>
    );
  }
  if (!dashboard) {
    return <Loader aria-label="Loading dashboard" />;
  }
  return (
    <Stack>
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Title order={2}>{dashboard.name}</Title>
          {dashboard.description && (
            <Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
              {dashboard.description}
            </Text>
          )}
        </div>
        <Button variant="default" onClick={run} disabled={dashboard.charts.length === 0}>
          Refresh
        </Button>
      </Group>
      {dashboard.charts.length === 0 ? (
        <Card withBorder>
          <Text c="dimmed" size="sm">
            This dashboard has no charts yet.
          </Text>
        </Card>
      ) : (
        <DashboardGrid items={dashboard.charts}>
          {(chart) => <DashboardBox chart={chart} run={state.runs[chart.id]} />}
        </DashboardGrid>
      )}
    </Stack>
  );
}
