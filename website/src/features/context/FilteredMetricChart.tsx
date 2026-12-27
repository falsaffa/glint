import { create } from '@bufbuild/protobuf';
import { Group, Stack } from '@mantine/core';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { filterClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { ContextChart } from '../../gen/glint/v1/context_pb';
import { FilterValueSchema } from '../../gen/glint/v1/filter_pb';
import { valuesFromSearch, writeValuesToAddress } from '../filters/address';
import { FilterButton } from '../filters/FilterBar';
import { foundTextOptions } from '../filters/options';
import { choiceToProto, type FilterChoice } from '../filters/value';
import { foundTargets, type ChartFilter, type FoundTarget } from '../query/querySlice';
import { filtersFrom } from './draft';
import { MetricChart } from './MetricChart';

/** Puts the connection whose chart is shown in the address. The other charts' filter values go. */
export function writeConnectionToAddress(connectionId: string) {
  writeValuesToAddress({});
  const url = new URL(window.location.href);
  url.searchParams.set('connection', connectionId);
  window.history.replaceState(window.history.state, '', url);
}

/** What the page needs of a metric's chart, or of one that's attached to an entry. */
type Shown = Pick<ContextChart, 'connectionId' | 'query' | 'config' | 'filters'>;

/** A metric's or an attached chart with its filters above it. Their values are in the address, as an AI app's link has them. */
export function FilteredMetricChart({ chart }: { chart: Shown }) {
  const { connectionId, query: sql, config } = chart;
  const list = useMemo(() => filtersFrom(chart.filters), [chart]);
  const [values, setValues] = useState<Record<string, FilterChoice>>(() => {
    const given = valuesFromSearch(window.location.search);
    return Object.fromEntries(Object.entries(given).filter(([id]) => list.some((filter) => filter.id === id)));
  });
  const [found, setFound] = useState<{ targets: FoundTarget[]; unreadable: string } | { failure: string } | null>(null);

  useEffect(() => {
    if (list.length === 0) {
      return;
    }
    const finding = new AbortController();
    filterClient.findFilters({ connectionId, query: sql }, { signal: finding.signal }).then(
      ({ targets, unreadable }) => setFound({ targets: foundTargets(sql, targets), unreadable }),
      (error: unknown) => !finding.signal.aborted && setFound({ failure: errorMessage(error) }),
    );
    return () => finding.abort();
  }, [list, connectionId, sql]);

  const filters = useMemo(
    () =>
      list.flatMap(({ id, name, targets }) => {
        const value = values[id];
        return value ? [create(FilterValueSchema, { targets, name, value: choiceToProto(value) })] : [];
      }),
    [list, values],
  );
  const change = (id: string, value: FilterChoice | null) => {
    const next = { ...values };
    if (value) {
      next[id] = value;
    } else {
      delete next[id];
    }
    setValues(next);
    writeValuesToAddress(next);
  };

  return (
    <Stack gap="sm">
      {list.length > 0 && (
        <Group gap="xs" justify="flex-end" role="group" aria-label="Chart filters">
          {list.map((filter) => (
            <MetricFilter
              key={filter.id}
              chart={chart}
              filter={filter}
              value={values[filter.id] ?? null}
              found={found && 'targets' in found ? found.targets : null}
              onChange={(value) => change(filter.id, value)}
            />
          ))}
        </Group>
      )}
      {found && 'failure' in found && <Callout kind="error">{found.failure}</Callout>}
      <MetricChart connectionId={connectionId} sql={sql} config={config} filters={filters} />
    </Stack>
  );
}

interface MetricFilterProps {
  chart: Shown;
  filter: ChartFilter;
  value: FilterChoice | null;
  /** Null until they're found. */
  found: FoundTarget[] | null;
  onChange: (value: FilterChoice | null) => void;
}

function MetricFilter({ chart: { connectionId, query: sql }, filter, value, found, onChange }: MetricFilterProps) {
  const targets = useMemo(() => found?.filter((t) => filter.targets.includes(t.target)) ?? [], [found, filter]);
  // The picker reads the values again when this changes.
  const loadOptions = useCallback(() => foundTextOptions(connectionId, sql, targets), [connectionId, sql, targets]);
  return (
    <FilterButton
      filter={filter}
      value={value}
      missing={found !== null && targets.length < filter.targets.length}
      targets={targets}
      loadOptions={loadOptions}
      onChange={onChange}
    />
  );
}
