import { Alert, Box, Center, Loader, Text } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';

import { queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Chart, ChartProblems } from '../../charts/Chart';
import { useAppSelector } from '../../store';
import { openConfig } from '../dashboards/DashboardBox';
import type { QueryResult } from '../query/querySlice';

interface Props {
  connectionId: string;
  sql: string;
  config: string;
  height?: number;
}

type Run = { of: string; result: QueryResult } | { of: string; failure: string };

/** A metric's chart, run each time it's shown, since its results are never kept. */
export function MetricChart({ connectionId, sql, config, height = 360 }: Props) {
  const checked = useMemo(() => openConfig(config), [config]);
  const timeZone = useAppSelector((state) => state.connections.items?.find(({ id }) => id === connectionId)?.timeZone);
  const key = JSON.stringify([connectionId, sql]);
  const [run, setRun] = useState<Run | null>(null);

  useEffect(() => {
    const running = new AbortController();
    queryClient.runQuery({ connectionId, sql }, { signal: running.signal }).then(
      ({ outcome }) => {
        if (outcome.case !== 'result') {
          setRun({ of: key, failure: outcome.value?.message ?? 'Glint sent an empty answer. Try again.' });
          return;
        }
        const { columns, rows, truncated, durationMs } = outcome.value;
        setRun({
          of: key,
          result: {
            columns: columns.map(({ name, type }) => ({ name, type })),
            rows: rows.map((row) => row.values.map((value) => value.text ?? null)),
            truncated,
            durationMs: Number(durationMs),
          },
        });
      },
      (error: unknown) => !running.signal.aborted && setRun({ of: key, failure: errorMessage(error) }),
    );
    return () => running.abort();
  }, [key, connectionId, sql]);

  if (!checked.ok) {
    return <ChartProblems problems={checked.problems} />;
  }
  if (run?.of !== key) {
    return (
      <Center h={height}>
        <Loader size="sm" aria-label="Loading the chart" />
      </Center>
    );
  }
  if ('failure' in run) {
    return (
      <Alert color="red" title="The chart’s query failed">
        <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
          {run.failure}
        </Text>
      </Alert>
    );
  }
  if (run.result.rows.length === 0) {
    return (
      <Center h={height}>
        <Text size="sm" c="dimmed">
          The query returned no rows.
        </Text>
      </Center>
    );
  }
  return (
    <Box h={height}>
      <Chart config={checked.value} data={run.result} height="fill" minHeight={0} timeZone={timeZone} />
    </Box>
  );
}
