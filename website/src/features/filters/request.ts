import { create } from '@bufbuild/protobuf';

import { ChartFilterValueSchema, type ChartFilterValue } from '../../gen/glint/v1/chart_pb';
import { DashboardFilterValueSchema, type DashboardFilterValue } from '../../gen/glint/v1/dashboard_content_pb';
import { FilterValueSchema, type FilterValue } from '../../gen/glint/v1/filter_pb';
import type { RootState } from '../../store';
import { chartsOf } from '../documents/documentSlice';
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
        refuse: `The filter “${filter.name || 'Untitled'}” isn’t in the SQL any more. Use the chart’s own value for it, or fix it in the Filters tab.`,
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
  dashboardChart?: { dashboardId: string; chartId: string; filters: DashboardFilterValue[] };
  documentChart?: { documentId: string; chartId: string; filters: DashboardFilterValue[] };
} {
  const request = filterRequest(state);
  const { saved, filters } = state.query;
  const ownValues = () =>
    Object.entries(filters.values).map(([filterId, value]) =>
      create(DashboardFilterValueSchema, {
        filterId,
        value: create(FilterValueSchema, { value: choiceToProto(value) }),
      }),
    );
  const onDashboard = savedDashboardChart(state);
  if (!request.refuse && onDashboard) {
    return { filters: [], dashboardChart: { ...onDashboard, filters: ownValues() } };
  }
  const inDocument = savedDocumentChart(state);
  if (!request.refuse && inDocument) {
    return { filters: [], documentChart: { ...inDocument, filters: ownValues() } };
  }
  if (!saved || request.refuse || !runsAsSaved(state)) {
    return request;
  }
  const values = Object.entries(filters.values).map(([filterId, value]) =>
    create(ChartFilterValueSchema, { filterId, value: choiceToProto(value) }),
  );
  return { filters: [], chart: { id: saved.id, filters: values } };
}

/**
 * The saved dashboard chart in the editor, if it would run just as the
 * dashboard has it, so it runs through the dashboard and needs no Can query.
 */
function savedDashboardChart({ query, dashboard }: RootState): { dashboardId: string; chartId: string } | null {
  const { editing } = query;
  if (!editing?.chartId || editing.owner.kind !== 'dashboard' || dashboard.saved?.id !== editing.owner.id) {
    return null;
  }
  const chart = dashboard.saved.charts.find((c) => c.id === editing.chartId);
  const same =
    chart !== undefined &&
    chart.sql !== '' &&
    query.sql === chart.sql &&
    query.connectionId === chart.connectionId &&
    canonicalJson(query.filters.list) === canonicalJson(chart.filters);
  return same ? { dashboardId: editing.owner.id, chartId: editing.chartId } : null;
}

/**
 * The saved document chart in the editor, if it would run just as the
 * document has it, so it runs through the document. Someone with the document
 * shared with them may not be able to query its database.
 */
function savedDocumentChart({ query, document }: RootState): { documentId: string; chartId: string } | null {
  const { editing } = query;
  if (!editing?.chartId || editing.owner.kind !== 'document' || document.saved?.id !== editing.owner.id) {
    return null;
  }
  const chart = chartsOf(document.saved).find((c) => c.id === editing.chartId);
  const same =
    chart !== undefined &&
    chart.sql !== '' &&
    query.sql === chart.sql &&
    query.connectionId === chart.connectionId &&
    canonicalJson(query.filters.list) === canonicalJson(chart.filters);
  return same ? { documentId: editing.owner.id, chartId: editing.chartId } : null;
}

/** Whether each of a filter's targets is in the SQL, when that's known. */
export function missingTargets({ query }: RootState, targets: string[]): string[] {
  const found = query.filters.found;
  if (!found || found.sql !== query.sql) {
    return [];
  }
  return targets.filter((t) => !found.targets.some((f) => f.target === t));
}
