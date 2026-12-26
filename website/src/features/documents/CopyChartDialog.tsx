import { Anchor, Loader, Modal, NavLink, ScrollArea, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { dashboardClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { DashboardChart } from '../../gen/glint/v1/dashboard_content_pb';
import { openConfig } from '../dashboards/DashboardBox';
import { FolderItems } from '../folders/FolderItems';
import { chartKind } from '../folders/useCharts';
import { copyOfDashboardChart, copyOfSavedChart, type DocumentChart } from './documentSlice';
import { Callout } from '../../components/Callout';

/** What kind of chart a config makes, in words. */
function kindOf(config: string) {
  const opened = openConfig(config);
  return chartKind(opened.ok ? opened.value.type : '');
}

/** Where a copy comes from: a saved chart, or one of a dashboard's. */
export type CopyFrom = 'chart' | 'dashboard';

const titles: Record<CopyFrom, string> = {
  chart: 'Copy a saved chart',
  dashboard: 'Copy a chart from a dashboard',
};

/**
 * Picks a chart to copy into the document, a saved one or a dashboard's. The
 * copy is the document's own, so changing or deleting the original never
 * changes it: unlike a link, which shows the saved chart as it is now.
 */
export function CopyChartDialog({
  from,
  canLink = true,
  onCopy,
  onClose,
}: {
  from: CopyFrom;
  /** Whether a chart can be linked to instead. */
  canLink?: boolean;
  onCopy: (chart: DocumentChart) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** The dashboard chosen, to choose one of its charts. */
  const [dashboard, setDashboard] = useState<{ id: string; name: string; charts: DashboardChart[] | null } | null>(
    null,
  );

  const copySaved = async (id: string) => {
    setBusy(id);
    setFailure(null);
    try {
      onCopy(await copyOfSavedChart(id));
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const openDashboard = async (id: string, name: string) => {
    setFailure(null);
    setDashboard({ id, name, charts: null });
    try {
      const { dashboard: found } = await dashboardClient.getDashboard({ id });
      setDashboard({ id, name, charts: found?.charts ?? [] });
    } catch (error) {
      setDashboard(null);
      setFailure(errorMessage(error));
    }
  };

  const copyFromDashboard = (chart: DashboardChart) => {
    setFailure(null);
    try {
      onCopy(copyOfDashboardChart(chart));
    } catch (error) {
      setFailure((error as Error).message);
    }
  };

  return (
    <Modal opened onClose={onClose} title={titles[from]} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          The document gets its own copy, with its filters. It won’t change when the original does, and stays if the
          original is deleted.{canLink && ' To show a chart as it is now instead, link to it.'}
        </Text>
        {failure && <Callout kind="error">{failure}</Callout>}
        {from === 'chart' ? (
          <FolderItems kind="chart" action="Copy" busy={busy} onChoose={(chart) => void copySaved(chart.id)} />
        ) : dashboard === null ? (
          <FolderItems
            kind="dashboard"
            action="Open"
            busy={null}
            onChoose={(item) => void openDashboard(item.id, item.name)}
          />
        ) : (
          <Stack gap="xs">
            <Anchor component="button" type="button" size="sm" onClick={() => setDashboard(null)}>
              ← All dashboards
            </Anchor>
            <Text fw={600}>{dashboard.name}</Text>
            {dashboard.charts === null ? (
              <Loader size="sm" aria-label="Loading the dashboard’s charts" />
            ) : dashboard.charts.length === 0 ? (
              <Text size="sm" c="dimmed">
                This dashboard has no charts.
              </Text>
            ) : (
              <ScrollArea.Autosize mah={360} type="auto">
                <Stack gap={2} role="group" aria-label="Charts">
                  {dashboard.charts.map((chart) => (
                    <NavLink
                      key={chart.id}
                      component="button"
                      label={chart.title || 'Untitled chart'}
                      description={kindOf(chart.config)}
                      rightSection="Copy"
                      onClick={() => copyFromDashboard(chart)}
                    />
                  ))}
                </Stack>
              </ScrollArea.Autosize>
            )}
          </Stack>
        )}
      </Stack>
    </Modal>
  );
}
