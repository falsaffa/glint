import type { Completion } from '@codemirror/autocomplete';
import { PostgreSQL, type SQLDialect } from '@codemirror/lang-sql';
import { createContext, useContext } from 'react';
import { bigquery, clickhouse, formatDialect, postgresql, type DialectOptions } from 'sql-formatter';

import type { Connection } from '../connections/connectionsSlice';
import { ClickHouseSQL, clickHouseWord } from './clickhouseSql';
import { countInSql, type SqlKind } from './countInSql';
import { GoogleSQL } from './googleSql';
import { countInPipeline, formatPipeline } from './pipeline';

/**
 * How a kind of connection is queried: what the editor and the words around it
 * need to know. What differs between kinds asks the language, never the kind.
 */
export interface Language {
  /** What people call its queries, as in “Count in the SQL”. */
  word: string;
  /** The editor's name, as a label. */
  label: string;
  /** The SQL it's written in, for highlighting and suggestions. A query without one is JSON, as for MongoDB. */
  editor?: SQLDialect;
  /** How to suggest a keyword or function, if not in lowercase. */
  completion?: (word: string, type: string) => Completion;
  /** Tables are named on their own, without their schema, as a MongoDB connection's one database is. */
  namesWithoutSchema?: boolean;
  /** What a database's tables are called, as in “can't read any tables”. */
  tables: string;
  /** A condition a filter can change, for the Filters tab. */
  conditionExample: string;
  /** A time grain, for the Filters tab. */
  grainExample: string;
  /** Where filters' conditions are found, for people, with code in backticks. */
  conditionsFound: string;
  /** For formatting SQL. Each is imported on its own, so others stay out of the bundle. */
  formatter?: DialectOptions;
  /** The schema whose tables a query can name on their own. */
  defaultSchema?: string;
  /** Columns such as "device.category" are fields inside a record, so their names aren't quoted whole. */
  hasRecords?: boolean;
  /**
   * Rewrites a query so that the database counts each value of a column, for
   * Count in the SQL. Null for a query it can't rewrite.
   */
  countIn: (query: string, column: string) => { sql: string; counts: string } | null;
  /** Its queries are pipelines of stages, which can be shown and built as steps. */
  hasSteps?: boolean;
  /**
   * For a segment: what a table is called, its rows, what its condition is, with an example, and the words between
   * the table and its condition when shown, as in "Rows of customers where".
   */
  segment: { table: string; rows: string; condition: string; example: string; joins: string };
}

/** countInSql, for one kind of database. */
function counter(kind: SqlKind): Language['countIn'] {
  return (query, column) => countInSql(query, column, kind);
}

/** The languages of the databases Glint can connect to, by their connections' kind. */
const sqlCondition = "WHERE created_at >= '2026-01-01'";
const sqlGrain = "date_trunc('month', created_at)";
const sqlSegment = {
  table: 'Table',
  rows: 'rows',
  condition: 'What goes after WHERE',
  example: "canceled_at IS NULL AND plan <> 'trial'",
  joins: 'where',
};
const sqlConditions =
  'Glint finds conditions in a `WHERE`, `JOIN … ON`, or `HAVING` that compare a column with a date, text, a number, or true/false. For another filter, add its condition to the SQL.';

export const languages = {
  postgres: {
    word: 'SQL',
    label: 'SQL',
    tables: 'tables',
    conditionExample: sqlCondition,
    grainExample: sqlGrain,
    conditionsFound: sqlConditions,
    editor: PostgreSQL,
    formatter: postgresql,
    defaultSchema: 'public',
    countIn: counter('postgres'),
    segment: sqlSegment,
  },
  bigquery: {
    word: 'SQL',
    label: 'SQL',
    tables: 'tables',
    conditionExample: sqlCondition,
    grainExample: sqlGrain,
    conditionsFound: sqlConditions,
    editor: GoogleSQL,
    formatter: bigquery,
    hasRecords: true,
    countIn: counter('bigquery'),
    segment: sqlSegment,
  },
  clickhouse: {
    word: 'SQL',
    label: 'SQL',
    tables: 'tables',
    conditionExample: sqlCondition,
    grainExample: 'toStartOfMonth(created_at)',
    conditionsFound:
      'Glint finds conditions in a `WHERE`, `PREWHERE`, `JOIN … ON`, or `HAVING` that compare a column with a date, text, a number, or true/false. For another filter, add its condition to the SQL.',
    editor: ClickHouseSQL,
    completion: clickHouseWord,
    formatter: clickhouse,
    countIn: counter('clickhouse'),
    segment: sqlSegment,
  },
  // A collection and an aggregation pipeline, in JSON.
  mongodb: {
    word: 'query',
    label: 'Query',
    tables: 'collections',
    conditionExample: '{"$match": {"created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}}}',
    grainExample: '{"$dateTrunc": {"date": "$created_at", "unit": "month"}}',
    conditionsFound:
      'Glint finds conditions in each `$match`, also in `$expr` and in the pipelines of `$lookup`, `$unionWith`, and `$facet`, that compare a field with a date, text, a number, or true/false. For another filter, add its condition to the query.',
    namesWithoutSchema: true,
    countIn: countInPipeline,
    hasSteps: true,
    segment: {
      table: 'Collection',
      rows: 'documents',
      condition: 'What goes in $match',
      example: '{"canceled_at": null, "plan": {"$ne": "trial"}}',
      joins: 'that match',
    },
  },
} satisfies Record<Connection['kind'], Language>;

/**
 * A connection's language, or Postgres's without one, as for a chart whose connection was deleted.
 * In ClickHouse, the connection says which database's tables need no more than their name.
 */
export function languageOf(connection: Pick<Connection, 'kind' | 'database'> | null | undefined): Language {
  if (connection?.kind === 'clickhouse') {
    return { ...languages.clickhouse, defaultSchema: connection.database };
  }
  return languages[connection?.kind ?? 'postgres'];
}

/** The language of the chart being edited, for what's inside the chart editor. Outside one, it's SQL. */
export const LanguageContext = createContext<Language>(languages.postgres);

export function useLanguage(): Language {
  return useContext(LanguageContext);
}

/**
 * Lays a query out in its language's style, keeping comments and the case of keywords.
 * Returns null for a query it can't read, which is left as it is.
 */
export function formatQuery(query: string, language: Language): string | null {
  if (!language.formatter) {
    return language.editor ? null : formatPipeline(query);
  }
  try {
    return formatDialect(query, { dialect: language.formatter, tabWidth: 2, keywordCase: 'preserve' });
  } catch {
    return null;
  }
}
