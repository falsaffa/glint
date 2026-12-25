import type { RootState } from '../../store';
import { readyToSave } from '../query/saving';
import type { ChartFields, FixedValue } from './documentSlice';

/**
 * The chart in the editor, as a document keeps one: what it is, and the
 * values its filters have there, which the document keeps as fixed values.
 * Null if it can't be saved yet, as the editor says why.
 */
export function chartFromEditor(state: RootState): { fields: ChartFields; fixedValues: FixedValue[] } | null {
  const { query } = state;
  const ready = readyToSave(state, query.connectionId);
  if (!ready.ok) {
    return null;
  }
  const filters = query.filters.list.map((f) => ({ ...f, name: f.name.trim() }));
  const fixedValues: FixedValue[] = Object.entries(query.filters.values).flatMap(([filterId, value]) =>
    filters.some((f) => f.id === filterId) ? [{ filterId, value }] : [],
  );
  return {
    fields: {
      title: query.name.trim(),
      description: query.description.trim(),
      connectionId: query.connectionId,
      sql: query.sql,
      config: ready.input.config ?? '',
      filters,
      canQuery: true,
    },
    fixedValues,
  };
}
