/*
 * Rewrites a query so that the database counts its values, instead of sending
 * every row. It only makes text for the SQL editor: what runs is always what
 * the editor shows.
 */

/** The name of the original query inside the new one. */
const inner = 'q';

/**
 * Wraps a query to return each value of one column and how many rows have it.
 * Returns null for SQL that can't go inside parentheses, or that can't be read.
 */
export function countInSql(sql: string, column: string): { sql: string; counts: string } | null {
  const read = readSql(sql);
  if (!read || !/^(select|with|values|table|\()$/i.test(read.start)) {
    return null;
  }
  // A comment can come after the last semicolon, so take out only the semicolon itself.
  const body = `${sql.slice(0, read.end)}${sql.slice(read.end).replace(/^;/, '')}`.trim();
  // Indenting would change text that runs over several lines.
  const lines = read.longText ? body : body.replace(/^(?=.*\S)/gm, '  ');
  const name = quoteName(column);
  const counts = column === 'count' ? 'how_many' : 'count';
  return {
    sql: `SELECT ${name}, count(*) AS ${counts}\nFROM (\n${lines}\n) AS ${inner}\nGROUP BY ${name}\nORDER BY ${name}`,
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
  /** Whether a quoted text or name runs over several lines. */
  longText: boolean;
}

/** Reads just enough SQL to tell quotes and comments from the rest. Returns null for several statements, or none. */
function readSql(sql: string): Read | null {
  // In order: comments, quotes of each kind, words, and anything else.
  const part =
    /--[^\n]*|\/\*|\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$|[eE]'(?:[^'\\]|\\[^]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|\s+|[^]/y;
  let start = '';
  let end: number | null = null;
  let longText = false;
  for (let at = 0; at < sql.length; at = part.lastIndex) {
    part.lastIndex = at;
    const text = part.exec(sql)![0];
    if (text.startsWith('--') || !text.trim()) {
      continue;
    }
    if (text === '/*') {
      const close = endOfComment(sql, at);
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
    if (end !== null || text === "'" || text === '"') {
      return null; // A second statement, or a quote that never closes.
    }
    start ||= text;
    if (/^\$.*\$$/.test(text)) {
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
  return start ? { start, end: end ?? sql.length, longText } : null;
}

/** Where a comment ends. Postgres allows comments inside comments. */
function endOfComment(sql: string, from: number): number | null {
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
export function quoteName(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !keywords.has(name) ? name : `"${name.replaceAll('"', '""')}"`;
}

/** Postgres's own list of the words that can't be, or may not be, a bare name in a SELECT. */
const keywords = new Set(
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
