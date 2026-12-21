import { create } from '@bufbuild/protobuf';

import { FilterValueSchema, type FilterValue } from '../../gen/glint/v1/filter_pb';
import type { RootState } from '../../store';
import { toProto } from './time';

/**
 * The filter periods to send with a run. A filter with a period that's no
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
        refuse: `The filter “${filter.name || 'Untitled'}” isn’t in the SQL any more. Use the chart’s own period for it, or fix it in Filters.`,
      };
    }
    filters.push(
      create(FilterValueSchema, { targets: filter.targets, value: { case: 'time', value: toProto(value) } }),
    );
  }
  return { filters };
}

/** Whether each of a filter's targets is in the SQL, when that's known. */
export function missingTargets({ query }: RootState, targets: string[]): string[] {
  const found = query.filters.found;
  if (!found || found.sql !== query.sql) {
    return [];
  }
  return targets.filter((t) => !found.targets.some((f) => f.target === t));
}
