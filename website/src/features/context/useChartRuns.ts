import { create, toJson } from '@bufbuild/protobuf';
import { useEffect, useMemo, useRef, useState } from 'react';

import { queryClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { FilterValueSchema, type FilterValue } from '../../gen/glint/v1/filter_pb';
import { currentValue, runningAtOnce, toRun, type ChartRun, type Dashboard, type DashboardChart } from '../dashboards/dashboardSlice';
import { choiceToProto, type FilterChoice } from '../filters/value';

interface Request {
  connectionId: string;
  query: string;
  filters: FilterValue[];
}

/** The values that a dashboard's filters give a chart's own, through their links. */
function valuesOf({ filters }: Dashboard, values: Record<string, FilterChoice>, chart: DashboardChart): FilterValue[] {
  return filters.flatMap((filter) => {
    const value = currentValue(filter, values);
    const targets = filter.links
      .filter((link) => link.chartId === chart.id)
      .flatMap((link) => chart.filters.find((f) => f.id === link.filterId)?.targets ?? []);
    return value && targets.length > 0
      ? [create(FilterValueSchema, { targets, name: filter.name, value: choiceToProto(value) })]
      : [];
  });
}

const keyOf = ({ connectionId, query, filters }: Request) =>
  JSON.stringify([connectionId, query, filters.map((filter) => toJson(FilterValueSchema, filter))]);

/**
 * Runs the charts of a dashboard's copy, a few at a time, by the chart. The copy
 * is on no dashboard that the server could run, so their SQL goes with each. One
 * runs again only when its SQL or its filters' values change.
 */
export function useChartRuns(dashboard: Dashboard, values: Record<string, FilterChoice>): Record<string, ChartRun> {
  const requests = useMemo(
    () =>
      new Map(
        dashboard.charts.flatMap((chart) => {
          const { id, connectionId, sql } = chart;
          return connectionId && sql ? [[id, { connectionId, query: sql, filters: valuesOf(dashboard, values, chart) }] as const] : [];
        }),
      ),
    [dashboard, values],
  );
  const wanted = useMemo(() => new Map([...requests.values()].map((request) => [keyOf(request), request])), [requests]);
  /** What each query gave. Charts with the same one share it. */
  const [ran, setRan] = useState<Record<string, ChartRun>>({});
  const done = useRef(new Set<string>());
  const keys = [...wanted.keys()].sort().join('\n');

  useEffect(() => {
    const running = new AbortController();
    const { signal } = running;
    const queue = [...wanted].filter(([key]) => !done.current.has(key));
    const worker = async () => {
      for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
        const [key, request] = next;
        let run: ChartRun;
        try {
          run = toRun((await queryClient.runQuery(request, { signal })).outcome);
        } catch (error) {
          run = { kind: 'failure', message: errorMessage(error) };
        }
        // A cancelled one runs again if it's still wanted.
        if (!signal.aborted) {
          done.current.add(key);
          setRan((now) => ({ ...now, [key]: run }));
        }
      }
    };
    void Promise.all(Array.from({ length: runningAtOnce }, worker));
    return () => running.abort();
    // The keys say when what's wanted differs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  return useMemo(
    () => Object.fromEntries([...requests].map(([id, request]) => [id, ran[keyOf(request)] ?? ({ kind: 'running' } as const)])),
    [requests, ran],
  );
}
