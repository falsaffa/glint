import { PostgreSQL, StandardSQL, type SQLDialect } from '@codemirror/lang-sql';
import { bigquery, clickhouse, formatDialect, postgresql, type DialectOptions } from 'sql-formatter';

import type { Connection } from '../connections/connectionsSlice';
import { GoogleSQL } from './googleSql';

/** What the SQL editor needs to know about a database's SQL. */
export interface Dialect {
  /** For highlighting and suggestions. */
  editor: SQLDialect;
  /** For formatting. Each is imported on its own, so others stay out of the bundle. */
  formatter: DialectOptions;
  /** The schema whose tables SQL can name on their own. */
  defaultSchema?: string;
  /** Columns such as "device.category" are fields inside a record, so their names aren't quoted whole. */
  hasRecords?: boolean;
}

/** The databases Glint can connect to, by their connections' kind. */
export const dialects = {
  postgres: { editor: PostgreSQL, formatter: postgresql, defaultSchema: 'public' },
  bigquery: { editor: GoogleSQL, formatter: bigquery, hasRecords: true },
  // Glint can't run ClickHouse's SQL yet, so this is only a start.
  clickhouse: { editor: StandardSQL, formatter: clickhouse },
} satisfies Record<Connection['kind'], Dialect>;

/**
 * Lays SQL out in the dialect's style, keeping comments and the case of keywords.
 * Returns null for SQL it can't read, which is left as it is.
 */
export function formatSql(sql: string, dialect: Dialect): string | null {
  try {
    return formatDialect(sql, { dialect: dialect.formatter, tabWidth: 2, keywordCase: 'preserve' });
  } catch {
    return null;
  }
}
