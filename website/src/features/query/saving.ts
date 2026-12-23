import type { MessageInitShape } from '@bufbuild/protobuf';
import { createSelector } from '@reduxjs/toolkit';

import type { ChartConfig } from '../../charts/config';
import { draftFromConfig, type ChartDraft } from '../../charts/draft';
import { suggestConfig } from '../../charts/suggest';
import { upgradeConfig } from '../../charts/upgrade';
import { parseConfig, validateConfig } from '../../charts/validate';
import type { Chart, ChartInputSchema } from '../../gen/glint/v1/chart_pb';
import type { RootState } from '../../store';
import { missingTargets } from '../filters/request';
import { kindFromProto, kindToProto } from '../filters/value';
import { accessFromProto } from '../folders/foldersSlice';
import type { SavedChart } from './querySlice';

/*
 * Loaded with the chart code, which checks configs, so the rest of the page
 * doesn't wait for it.
 */

/** Stands behind a saved config that no longer fits the format, which the JSON then shows the problems of. */
const standIn: ChartConfig = { version: 1, type: 'pie', slices: { column: '?' }, value: { column: '?' } };

/** Turns a chart from the server into one the page can show, upgrading its config to the latest version. */
export function openChart(chart: Chart): { ok: true; saved: SavedChart } | { ok: false; message: string } {
  const opened = draftFromStored(chart.config);
  return opened.ok ? { ok: true, saved: savedFrom(chart, opened.draft) } : opened;
}

/**
 * Turns a stored config into one to edit, upgraded to the latest version. One
 * that no longer fits the format opens with its problems shown in the JSON.
 */
export function draftFromStored(config: string): { ok: true; draft: ChartDraft } | { ok: false; message: string } {
  let stored: unknown;
  try {
    stored = JSON.parse(config);
  } catch {
    return { ok: false, message: 'The chart config isn’t JSON.' };
  }
  const upgraded = upgradeConfig(stored);
  if (!upgraded.ok) {
    return upgraded;
  }
  const valid = validateConfig(upgraded.value);
  const draft: ChartDraft = valid.ok
    ? draftFromConfig(valid.value)
    : { json: JSON.stringify(upgraded.value, null, 2), config: standIn, configIsCurrent: false };
  return { ok: true, draft };
}

/** A chart as the server saved it, with the draft that the page saved. */
export function savedFrom(chart: Chart, draft: ChartDraft): SavedChart {
  return {
    id: chart.id,
    folderId: chart.folderId,
    version: Number(chart.version),
    name: chart.name,
    description: chart.description,
    connectionId: chart.connectionId || null,
    sql: chart.sql,
    draft,
    filters: chart.filters.map(({ id, name, kind, targets }) => ({
      id,
      name,
      kind: kindFromProto(kind),
      targets: [...targets],
    })),
    access: accessFromProto(chart.access),
    folderAccess: accessFromProto(chart.folderAccess),
    canQuery: chart.canQuery,
  };
}

/** The chart that saving would save: the one being edited, or else the one suggested for the results. */
export const selectDraftToSave = createSelector(
  [
    (state: RootState) => state.query.chart,
    (state: RootState) => (state.query.outcome?.kind === 'result' ? state.query.outcome.result : null),
  ],
  (edited, data): ChartDraft | null => {
    if (edited) {
      return edited;
    }
    const suggested = data && data.rows.length > 0 ? suggestConfig(data) : null;
    return suggested && draftFromConfig(suggested);
  },
);

const selectParsed = createSelector([selectDraftToSave], (draft) => draft && parseConfig(draft.json));

export type SaveReady =
  { ok: true; input: MessageInitShape<typeof ChartInputSchema>; draft: ChartDraft } | { ok: false; reason: string };

/** What to send to save the page's chart, or why it can't be saved yet. */
export function readyToSave(state: RootState, connectionId: string | null): SaveReady {
  const { name, description, sql } = state.query;
  const draft = selectDraftToSave(state);
  const parsed = selectParsed(state);
  if (!sql.trim()) {
    return { ok: false, reason: 'Write the SQL first.' };
  }
  if (!draft || !parsed) {
    return { ok: false, reason: 'Run the query to set up its chart first.' };
  }
  // A config that fits the format can be saved, even if it doesn't fit the results.
  if (!parsed.ok) {
    return { ok: false, reason: 'Fix the mistakes in the chart config first.' };
  }
  // A saved filter must change something, so the server checks this too.
  const filters = state.query.filters.list;
  if (filters.some((f) => !f.name.trim())) {
    return { ok: false, reason: 'Name each filter first, in Filters.' };
  }
  const lost = filters.find((f) => missingTargets(state, f.targets).length > 0);
  if (lost) {
    return {
      ok: false,
      reason: `The filter “${lost.name.trim()}” isn’t in the SQL any more. Fix it in Filters first.`,
    };
  }
  return {
    ok: true,
    draft,
    input: {
      name,
      description,
      connectionId: connectionId ?? '',
      sql,
      config: JSON.stringify(parsed.value),
      filters: filters.map(({ id, name, kind, targets }) => ({
        id,
        name: name.trim(),
        kind: kindToProto(kind),
        targets,
      })),
    },
  };
}
