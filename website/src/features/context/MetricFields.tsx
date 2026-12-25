import { Button, Card, Checkbox, Group, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { chartClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { Connection } from '../connections/connectionsSlice';
import { PickChartDialog } from '../folders/PickChartDialog';
import type { ChartFilter } from '../query/querySlice';
import { copyOf, withConnection, type ChartDraft, type EntryDraft } from './draft';
import { MetricChart } from './MetricChart';

interface Props {
  draft: EntryDraft;
  onChange: (draft: EntryDraft) => void;
  connections: Connection[];
  /** Opens the chart editor, for one of the charts or a new one. */
  onEdit: (chart: ChartDraft | null) => void;
}

/** A metric's charts: one for each connection it can be worked out on. They're the metric's own, and never in Browse. */
export function MetricFields({ draft, onChange, connections, onEdit }: Props) {
  const { charts } = draft;
  const [picking, setPicking] = useState(false);

  const copy = async (chartId: string) => {
    try {
      const { chart } = await chartClient.getChart({ id: chartId });
      if (!chart?.connectionId) {
        return 'This chart’s database was deleted, so it can’t be a metric.';
      }
      if (charts.some((c) => c.connectionId === chart.connectionId)) {
        return 'There’s already a chart for this one’s connection. Remove that first.';
      }
      onChange(withConnection({ ...draft, charts: [...charts, copyOf(chart)] }, chart.connectionId));
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  };

  return (
    <Stack gap="sm">
      <div>
        <Text size="sm" fw={500}>
          Charts
        </Text>
        <Text size="xs" c="dimmed">
          How the number is worked out on each connection. They belong to the metric, so they aren’t in Browse. Results
          are never kept.
        </Text>
      </div>
      {charts.map((chart) => (
        <Card key={chart.key} withBorder component="fieldset" aria-label="Chart" m={0}>
          <Stack gap="sm">
            <Group justify="space-between">
              <Text size="sm" fw={600}>
                {connections.find(({ id }) => id === chart.connectionId)?.name ?? 'A deleted connection'}
              </Text>
              <Group gap="xs">
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  onClick={() => onChange({ ...draft, charts: charts.filter((c) => c.key !== chart.key) })}
                >
                  Remove
                </Button>
                <Button size="xs" variant="default" onClick={() => onEdit(chart)}>
                  Edit chart
                </Button>
              </Group>
            </Group>
            {chart.connectionId && (
              <MetricChart connectionId={chart.connectionId} sql={chart.sql} config={chart.config} height={240} />
            )}
            <PeriodHint filters={chart.filters} />
            <Checkbox
              label="Its periods add up"
              description="Days add up to a month for sales, but not for active customers, who would be counted more than once."
              checked={chart.addsUp}
              onChange={(event) => {
                const addsUp = event.currentTarget.checked;
                onChange({ ...draft, charts: charts.map((c) => (c.key === chart.key ? { ...c, addsUp } : c)) });
              }}
            />
          </Stack>
        </Card>
      ))}
      {(charts.length === 0 || charts.length < connections.length) && (
        <Group gap="xs">
          <Button variant="default" size="xs" onClick={() => setPicking(true)}>
            Copy a saved chart
          </Button>
          <Button variant="default" size="xs" onClick={() => onEdit(null)}>
            Make a new chart
          </Button>
        </Group>
      )}
      {picking && (
        <PickChartDialog
          title="Copy a saved chart"
          about="The metric gets its own copy, with its filters. Changing or deleting the saved chart won’t change the metric."
          onPick={copy}
          onClose={() => setPicking(false)}
        />
      )}
    </Stack>
  );
}

/** Says why the chart can't be asked for a period, which needs one date filter. */
function PeriodHint({ filters }: { filters: ChartFilter[] }) {
  const dates = filters.filter(({ kind }) => kind === 'date').length;
  if (dates === 1) {
    return null;
  }
  return (
    <Text size="xs" c="dimmed">
      {dates === 0
        ? 'It has no date filter, so AI apps can’t ask it for a period, such as last March. Edit the chart to add one in its Filters tab.'
        : 'It has several date filters, so AI apps can’t ask it for a period, such as last March. Edit the chart to keep only one.'}
    </Text>
  );
}
