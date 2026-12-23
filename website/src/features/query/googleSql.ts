import { SQLDialect } from '@codemirror/lang-sql';

// From https://cloud.google.com/bigquery/docs/reference/standard-sql/lexical,
// with the words that its queries use without reserving them.
const keywords = `
  all and any array as asc assert_rows_modified at between by case cast collate contains create cross cube current
  default define desc distinct else end enum escape except exclude exists extract false fetch following for from full
  group grouping groups hash having if ignore in inner intersect interval into is join lateral left like limit lookup
  merge natural new no not null nulls of offset on or order outer over partition pivot preceding proto qualify range
  recursive replace respect right rollup rows safe_cast select set some struct table tablesample then to treat true
  unbounded union unnest unpivot using value when where window with within`;

const types = `
  bignumeric bool boolean bytes date datetime float64 geography int64 json numeric string time timestamp`;

const functions = `
  abs any_value approx_count_distinct array_agg array_length avg ceil coalesce concat count countif current_date
  current_datetime current_timestamp date_add date_diff date_sub date_trunc datetime_add datetime_diff datetime_sub
  datetime_trunc dense_rank ends_with first_value floor format format_date format_timestamp generate_array
  generate_date_array greatest ifnull json_query json_value lag last_value lead least length logical_and logical_or
  lower max min nullif parse_date parse_timestamp rank regexp_contains regexp_extract regexp_replace round row_number
  safe_divide split starts_with string_agg substr sum timestamp_add timestamp_diff timestamp_sub timestamp_trunc trim
  unix_seconds upper`;

const words = (text: string) => text.trim().replace(/\s+/g, ' ');

/** BigQuery's SQL, which CodeMirror doesn't come with. */
export const GoogleSQL = SQLDialect.define({
  keywords: words(keywords),
  types: words(types),
  builtin: words(functions),
  identifierQuotes: '`',
  doubleQuotedStrings: true,
  backslashEscapes: true,
  hashComments: true,
  specialVar: '@',
  caseInsensitiveIdentifiers: true,
});
