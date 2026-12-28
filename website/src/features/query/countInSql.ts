/*
 * Rewrites a query so that the database counts its values, instead of sending
 * every row. It only makes text for the SQL editor: what runs is always what
 * the editor shows.
 */

import type { Connection } from '../connections/connectionsSlice';

/** The name of the original query inside the new one. */
const inner = 'q';

/** How a database writes SQL, as far as wrapping a query needs to know. */
interface Syntax {
  /** What a query that can go inside parentheses starts with. */
  start: RegExp;
  /** In order: comments, quotes of each kind, words, and anything else. */
  part: RegExp;
  lineComment: RegExp;
  /** Marks around text with nothing escaped in it, which ends where the same mark comes again. */
  block?: RegExp;
  nestedComments: boolean;
  quoteName: (name: string) => string;
  /** Whether SETTINGS can end a query, which then has to stay at the end. */
  hasSettings?: boolean;
  /** A name the database made up for a column without one, which SQL around it can't use. */
  unnamed?: RegExp;
}

/**
 * Wraps a query to return each value of one column and how many rows have it.
 * Returns null for SQL that can't go inside parentheses, or that can't be read.
 */
export function countInSql(
  sql: string,
  column: string,
  kind: SqlKind,
): { sql: string; counts: string } | null {
  const syntax = syntaxes[kind];
  const read = readSql(sql, syntax);
  if (!read || !syntax.start.test(read.start) || syntax.unnamed?.test(column)) {
    return null;
  }
  // A comment can come after the last semicolon, so take out only the semicolon itself.
  const body = `${sql.slice(0, read.settings ?? read.end)}${sql.slice(read.end).replace(/^;/, '')}`.trim();
  const settings = read.settings === null ? '' : `\n${sql.slice(read.settings, read.end).trim()}`;
  // Indenting would change text that runs over several lines.
  const lines = read.longText ? body : body.replace(/^(?=.*\S)/gm, '  ');
  const name = syntax.quoteName(column);
  // BigQuery's names are the same in any case.
  const counts = column.toLowerCase() === 'count' ? 'how_many' : 'count';
  return {
    sql: `SELECT ${name}, count(*) AS ${counts}\nFROM (\n${lines}\n) AS ${inner}\nGROUP BY ${name}\nORDER BY ${name}${settings}`,
    counts,
  };
}

/** Where a filter's conditions are once their query has been wrapped. The server names places this way. */
export function targetInside(target: string): string {
  return target.replace(/^main\//, `main/from:${inner}/`);
}

/** Where they are once it's no longer wrapped, such as after an undo. */
export function targetOutside(target: string): string {
  const prefix = `main/from:${inner}/`;
  return target.startsWith(prefix) ? `main/${target.slice(prefix.length)}` : target;
}

interface Read {
  /** The first word, or an opening parenthesis. */
  start: string;
  /** Where the statement ends: at its semicolon, or at the end of the text. */
  end: number;
  /** Where the SETTINGS that end it start, if there are any. */
  settings: number | null;
  /** Whether a quoted text or name runs over several lines. */
  longText: boolean;
}

/** Reads just enough SQL to tell quotes and comments from the rest. Returns null for several statements, or none. */
function readSql(sql: string, { part, lineComment, block, nestedComments, hasSettings }: Syntax): Read | null {
  let start = '';
  let settings: number | null = null;
  let depth = 0;
  let end: number | null = null;
  let longText = false;
  for (let at = 0; at < sql.length; at = part.lastIndex) {
    part.lastIndex = at;
    const text = part.exec(sql)![0];
    if (lineComment.test(text) || !text.trim()) {
      continue;
    }
    if (text === '/*') {
      const close = endOfComment(sql, at, nestedComments);
      if (close === null) {
        return null;
      }
      part.lastIndex = close;
      continue;
    }
    if (text === ';') {
      end ??= at;
      continue;
    }
    if (end !== null || /^(['"`]|"""|''')$/.test(text)) {
      return null; // A second statement, or a quote that never closes.
    }
    start ||= text;
    depth += text === '(' ? 1 : text === ')' ? -1 : 0;
    if (hasSettings && depth === 0) {
      if (/^settings$/i.test(text) && /^\s+[`"]?\w+[`"]?\s*=/.test(sql.slice(part.lastIndex))) {
        settings ??= at;
      } else if (/^(union|except|intersect)$/i.test(text)) {
        settings = null; // They were only the first query's.
      }
    }
    if (block?.test(text)) {
      const close = sql.indexOf(text, at + text.length);
      if (close < 0) {
        return null;
      }
      longText ||= sql.slice(at, close).includes('\n');
      part.lastIndex = close + text.length;
    } else {
      longText ||= text.includes('\n');
    }
  }
  return start ? { start, end: end ?? sql.length, settings, longText } : null;
}

/** Where a comment ends. Only Postgres allows comments inside comments. */
function endOfComment(sql: string, from: number, nested: boolean): number | null {
  if (!nested) {
    const close = sql.indexOf('*/', from + 2);
    return close < 0 ? null : close + 2;
  }
  const mark = /\/\*|\*\//g;
  mark.lastIndex = from;
  let depth = 0;
  for (let found = mark.exec(sql); found; found = mark.exec(sql)) {
    depth += found[0] === '/*' ? 1 : -1;
    if (depth === 0) {
      return mark.lastIndex;
    }
  }
  return null;
}

/** Quotes a column's name only if Postgres would otherwise read it as something else. */
function quotePostgres(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !postgresKeywords.has(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

/** Postgres's own list of the words that can't be, or may not be, a bare name in a SELECT. */
const postgresKeywords = new Set(
  `all analyse analyze and any array as asc asymmetric authorization between bigint binary bit boolean
    both case cast char character check coalesce collate collation column concurrently constraint
    create cross current_catalog current_date current_role current_schema current_time
    current_timestamp current_user dec decimal default deferrable desc distinct do else end except
    exists extract false fetch float for foreign freeze from full grant greatest group grouping having
    ilike in initially inner inout int integer intersect interval into is isnull join lateral leading
    least left like limit localtime localtimestamp national natural nchar none normalize not notnull
    null nullif numeric offset on only or order out outer overlaps overlay placing position precision
    primary real references returning right row select session_user setof similar smallint some
    substring symmetric table tablesample then time timestamp to trailing treat trim true union unique
    user using values varchar variadic verbose when where window with xmlattributes xmlconcat
    xmlelement xmlexists xmlforest xmlnamespaces xmlparse xmlpi xmlroot xmlserialize xmltable
    json json_array json_arrayagg json_exists json_object json_objectagg json_query json_scalar json_serialize json_table json_value merge_action system_user`.split(
    /\s+/,
  ),
);

/** Quotes a column's name only if BigQuery would otherwise read it as something else. */
function quoteGoogle(name: string): string {
  return /^[a-z_]\w*$/i.test(name) && !googleKeywords.has(name.toLowerCase())
    ? name
    : `\`${name.replace(/[\\`]/g, '\\$&')}\``;
}

/** BigQuery's reserved words: https://cloud.google.com/bigquery/docs/reference/standard-sql/lexical#reserved_keywords */
const googleKeywords = new Set(
  `all and any array as asc assert_rows_modified at between by case cast collate contains create cross cube
    current default define desc distinct else end enum escape except exclude exists extract false fetch following
    for from full group grouping groups hash having if ignore in inner intersect interval into is join lateral
    left like limit lookup merge natural new no not null nulls of on or order outer over partition preceding proto
    qualify range recursive respect right rollup rows select set some struct tablesample then to treat true
    unbounded union unnest using when where window with within`.split(/\s+/),
);

/** Quotes a column's name only if ClickHouse would otherwise read it as something else. */
function quoteClickHouse(name: string): string {
  return /^[a-z_]\w*$/i.test(name) && !clickHouseWords.has(name.toLowerCase())
    ? name
    : `\`${name.replace(/[\\`]/g, '\\$&')}\``;
}

/** Each of ClickHouse's keywords was tried as a column's name, on 24.8 and 26.8, and only these weren't read as one. */
const clickHouseWords = new Set('all cube distinct false inf nan not null rollup top true'.split(' '));

/** The kinds of connection whose queries are SQL. */
export type SqlKind = Exclude<Connection['kind'], 'mongodb'>;

const syntaxes: Record<SqlKind, Syntax> = {
  postgres: {
    start: /^(select|with|values|table|\()$/i,
    part: /--[^\n]*|\/\*|\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$|[eE]'(?:[^'\\]|\\[^]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|\s+|[^]/y,
    lineComment: /^--/,
    block: /^\$.*\$$/,
    nestedComments: true,
    quoteName: quotePostgres,
  },
  bigquery: {
    // A query in pipe syntax starts with FROM.
    start: /^(select|with|from|\()$/i,
    // Even in raw text, such as r'\'', a backslash keeps the quote after it from ending the text.
    part: /--[^\n]*|#[^\n]*|\/\*|"""(?:[^"\\]|\\[^]|"(?!""))*"""|'''(?:[^'\\]|\\[^]|'(?!''))*'''|"""|'''|"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'|`(?:[^`\\\n]|\\[^])*`|[A-Za-z_]\w*|\s+|[^]/y,
    lineComment: /^(--|#)/,
    nestedComments: false,
    quoteName: quoteGoogle,
    unnamed: /^f\d+_$/,
  },
  clickhouse: {
    start: /^(select|with|from|\()$/i,
    part: /--[^\n]*|\/\/[^\n]*|#[ !][^\n]*|\/\*|\$\w*\$|‘[^’]*’|“[^”]*”|'(?:[^'\\]|\\[^]|'')*'|"(?:[^"\\]|\\[^]|"")*"|`(?:[^`\\]|\\[^]|``)*`|[A-Za-z_]\w*|\s+|[^]/y,
    lineComment: /^(--|\/\/|#[ !])/,
    block: /^\$.*\$$/,
    nestedComments: false,
    quoteName: quoteClickHouse,
    hasSettings: true,
  },
};
