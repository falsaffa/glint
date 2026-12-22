import { PostgreSQL, type SQLDialect } from '@codemirror/lang-sql';
import { formatDialect, postgresql, type DialectOptions } from 'sql-formatter';

/** What the SQL editor needs to know about a database's SQL. */
export interface Dialect {
  /** For highlighting and suggestions. */
  editor: SQLDialect;
  /** For formatting. Each is imported on its own, so others stay out of the bundle. */
  formatter: DialectOptions;
}

/**
 * The databases Glint can connect to. It's only Postgres for now; when there are
 * others, a connection will say which it is, and the SQL editor will use its dialect.
 */
export const dialects = {
  postgres: { editor: PostgreSQL, formatter: postgresql },
} satisfies Record<string, Dialect>;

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
