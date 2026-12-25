import { toJson } from '@bufbuild/protobuf';
import { Alert, Box, Center, Loader, Text } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';

import { queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Chart, ChartProblems } from '../../charts/Chart';
import { FilterValueSchema, type FilterValue } from '../../gen/glint/v1/filter_pb';
import { useAppSelector } from '../../store';
import { openConfig } from '../dashboards/DashboardBox';
import type { QueryResult } from '../query/querySlice';

interface Props {
  connectionId: string;
  sql: string;
  config: string;
  /** Values for its filters, in place of what its SQL says. */
  filters?: FilterValue[];
  height?: number;
}

const noFilters: FilterValue[] = [];

type Run = { of: string; result: QueryResult } | { of: string; failure: string };

/** A metric's chart, run each time it's shown, since its results are never kept. */
export function MetricChart({ connectionId, sql, config, filters = noFilters, height = 360 }: Props) {
  const checked = useMemo(() => openConfig(config), [config]);
  const timeZone = useAppSelector((state) => state.connections.items?.find(({ id }) => id === connectionId)?.timeZone);
  const key = JSON.stringify([connectionId, sql, filters.map((filter) => toJson(FilterValueSchema, filter))]);
  const [run, setRun] = useState<Run | null>(null);

  useEffect(() => {
    const running = new AbortController();
    queryClient.runQuery({ connectionId, sql, filters }, { signal: running.signal }).then(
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
    // The key says when the filters differ.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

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
