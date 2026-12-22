import { create } from '@bufbuild/protobuf';

import { ChartFilterValueSchema, type ChartFilterValue } from '../../gen/glint/v1/chart_pb';
import { FilterValueSchema, type FilterValue } from '../../gen/glint/v1/filter_pb';
import type { RootState } from '../../store';
import { canonicalJson } from '../query/changes';
import { choiceToProto } from './value';

/**
 * The filter values to send with a run. A filter with a value that's no
 * longer in the SQL stops the run, so it never runs without the filter.
 */
export function filterRequest({ query }: RootState): { filters: FilterValue[]; refuse?: string } {
  const { list, values, found } = query.filters;
  const current = found?.sql === query.sql ? found : null;
  const filters: FilterValue[] = [];
  for (const filter of list) {
    const value = values[filter.id];
    if (!value) {
      continue;
    }
    if (current && (current.unreadable || filter.targets.some((t) => !current.targets.some((f) => f.target === t)))) {
      return {
        filters,
        refuse: `The filter “${filter.name || 'Untitled'}” isn’t in the SQL any more. Use the chart’s own value for it, or fix it in Filters.`,
      };
    }
    filters.push(
      create(FilterValueSchema, {
        targets: filter.targets,
        name: filter.name.trim(),
        value: choiceToProto(value),
      }),
    );
  }
  return { filters };
}

/**
 * Whether the page would run just what the saved chart runs: its SQL, on its
 * database, with its filters. A new name or a new way of drawing it doesn't
 * change what runs.
 */
function runsAsSaved({ query }: RootState): boolean {
  const { saved } = query;
  return (
    saved !== null &&
    query.sql === saved.sql &&
    query.connectionId === saved.connectionId &&
    canonicalJson(query.filters.list) === canonicalJson(saved.filters)
  );
}

/**
 * How to run the page's query. A saved chart whose SQL, database, and filters
 * haven't changed runs on the server as saved, so it's run just as a document or
 * alert would run it, and needs no Can query on the database.
 */
export function runRequest(state: RootState): {
  filters: FilterValue[];
  refuse?: string;
  chart?: { id: string; filters: ChartFilterValue[] };
} {
  const request = filterRequest(state);
  const { saved, filters } = state.query;
  if (!saved || request.refuse || !runsAsSaved(state)) {
    return request;
  }
  const values = Object.entries(filters.values).map(([filterId, value]) =>
    create(ChartFilterValueSchema, { filterId, value: choiceToProto(value) }),
  );
  return { filters: [], chart: { id: saved.id, filters: values } };
}

/** Whether each of a filter's targets is in the SQL, when that's known. */
export function missingTargets({ query }: RootState, targets: string[]): string[] {
  const found = query.filters.found;
  if (!found || found.sql !== query.sql) {
    return [];
  }
  return targets.filter((t) => !found.targets.some((f) => f.target === t));
}
