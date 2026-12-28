import type { QueryResult as QueryResultMessage, ResultRow } from '../../gen/glint/v1/query_pb';
import type { QueryResult } from './querySlice';

/** A result as the server sends it, in the form that the store and charts use. */
export function readResult({ columns, rows, truncated, durationMs, totals }: QueryResultMessage): QueryResult {
  return {
    columns: columns.map(({ name, type }) => ({ name, type })),
    rows: rows.map(texts),
    ...(totals && { totals: texts(totals) }),
    truncated,
    durationMs: Number(durationMs),
  };
}

const texts = (row: ResultRow) => row.values.map((value) => value.text ?? null);
