import type { Completion } from '@codemirror/autocomplete';
import { SQLDialect } from '@codemirror/lang-sql';

// The words that queries use, from system.keywords in ClickHouse 26.8.
const keywords = `
  all and anti any apply array as asc asof between both by case cast collate cross cube current day desc describe
  distinct div else empty end escape except exists explain extract false fetch fill final first following for format
  from full global group grouping having hour if ilike in inner intersect interpolate interval into is join last
  leading left like limit local materialized minute mod month natural next not null nulls offset on only or order outer
  over paste partition preceding prewhere qualify quarter range recursive regexp replace respect right rollup row rows
  sample second select semi sets settings show staleness step table tables then ties to totals trailing true unbounded
  union using values view week when where window with year`;

// ClickHouse tells capitals apart in these, unlike in keywords.
const types = `
  Array BFloat16 Bool Date Date32 DateTime DateTime64 Decimal Decimal128 Decimal256 Decimal32 Decimal64 Enum16 Enum8
  FixedString Float32 Float64 IPv4 IPv6 Int128 Int16 Int256 Int32 Int64 Int8 JSON LowCardinality Map Nullable String
  Tuple UInt128 UInt16 UInt256 UInt32 UInt64 UInt8 UUID`;

const functions = `
  JSONExtractFloat JSONExtractInt JSONExtractString abs addDays addMonths anyLast argMax argMin arrayElement
  arrayFilter arrayJoin arrayMap arraySum avg avgIf ceil coalesce concat corr count countIf date_trunc dateDiff
  dense_rank dictGet domain endsWith first_value floor formatDateTime greatest groupArray groupUniqArray has hasAny
  ifNull isNotNull isNull lagInFrame last_value leadInFrame least length lower mapKeys mapValues match max median min
  multiIf notEmpty now nullIf parseDateTimeBestEffort position quantile quantiles rank replaceAll replaceRegexpAll
  retention round row_number splitByChar startsWith stddevPop stddevSamp substring subtractDays subtractMonths sum
  sumIf toDate toDate32 toDateTime toDateTime64 toDayOfWeek toDecimal64 toFloat64 toHour toInt64 toMonday toMonth
  toStartOfDay toStartOfFifteenMinutes toStartOfHour toStartOfInterval toStartOfMinute toStartOfMonth toStartOfQuarter
  toStartOfWeek toStartOfYear toString toTimeZone toUInt64 toYYYYMM toYear today topK trim tuple uniq uniqExact uniqIf
  upper windowFunnel yesterday`;

const words = (text: string) => text.trim().split(/\s+/);

/** CodeMirror looks words up in lowercase, so this has how each is written. */
const written = new Map([...words(types), ...words(functions)].map((word) => [word.toLowerCase(), word]));

/** ClickHouse's SQL, which CodeMirror doesn't come with. */
export const ClickHouseSQL = SQLDialect.define({
  keywords: words(keywords).join(' '),
  types: words(types).join(' ').toLowerCase(),
  builtin: words(functions).join(' ').toLowerCase(),
  // The first is what suggestions use.
  identifierQuotes: '`"',
  backslashEscapes: true,
  hashComments: true,
  slashComments: true,
  doubleDollarQuotedStrings: true,
  // It isn't true of ClickHouse, but without it a name such as eventDate is suggested in quotes.
  caseInsensitiveIdentifiers: true,
});

/** Suggests a word as ClickHouse needs it, such as toStartOfMonth. */
export function clickHouseWord(word: string, type: string): Completion {
  return { label: written.get(word.toLowerCase()) ?? word, type, boost: -1 };
}
