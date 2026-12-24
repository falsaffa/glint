import type {
  DistributionChartConfig,
  NumberChartConfig,
  SeriesChartConfig,
  SeriesConfig,
  TableChartConfig,
} from './config';
import { parseNumber } from './format';
import { numericTypes, timeTypes, type ChartData } from './resolve';

/** A split into more groups than this is hard to read. */
const maxGroups = 8;
/** Names of columns that identify rows, such as customer_id. */
const idName = /(^|_)id$/i;

/**
 * Suggests a first chart for a query's results, or returns null if no column can
 * be drawn as Y values.
 */
export function suggestConfig({ columns, rows }: ChartData): SeriesChartConfig | null {
  const usable = columns
    .map((column, index) => ({ ...column, index }))
    // A config can't tell columns with the same name apart.
    .filter(({ name }) => columns.filter((column) => column.name === name).length === 1);
  type Column = (typeof usable)[number];

  const isTime = ({ type }: Column) => timeTypes.has(type);
  const isNumber = ({ type }: Column) => numericTypes.has(type);
  const isText = (column: Column) => !isTime(column) && !isNumber(column);

  const x = usable.find(isTime) ?? usable.find(isText) ?? usable.find(isNumber);
  const numbers = usable.filter(
    (column) =>
      column !== x &&
      isNumber(column) &&
      // Postgres also has NaN and Infinity, which have no place on a chart.
      rows.every((row) => row[column.index] === null || parseNumber(row[column.index]!) !== null),
  );
  const y = numbers.find(({ name }) => !idName.test(name)) ?? numbers[0];
  if (!x || !y) {
    return null;
  }

  /** Whether there's at most one row for each X value, within each group if there are any. */
  const isUnique = (group?: Column) =>
    new Set(rows.map((row) => JSON.stringify([row[x.index], group && row[group.index]]))).size === rows.length;

  const series: SeriesConfig = { type: isTime(x) ? 'line' : 'bar', column: y.name };
  if (!isUnique()) {
    const split = usable.find((column) => {
      const groups = new Set(rows.map((row) => row[column.index]!)).size;
      return column !== x && isText(column) && groups >= 2 && groups <= maxGroups && isUnique(column);
    });
    if (split) {
      series.splitBy = { column: split.name };
    }
  }
  return { version: 1, type: 'series', x: { column: x.name }, series: [series] };
}

/** A lone column of numbers is a set of values, so its first chart is how they spread out. An ID measures nothing. */
function suggestDistribution({ columns, rows }: ChartData): DistributionChartConfig | null {
  const [column] = columns;
  if (columns.length !== 1 || rows.length < 2 || !numericTypes.has(column!.type) || idName.test(column!.name)) {
    return null;
  }
  const values = rows.flatMap(([text]) => (text === null ? [] : [text!]));
  // Postgres also has NaN and Infinity, which have no place on a chart.
  return values.length > 0 && values.every((text) => parseNumber(text) !== null)
    ? { version: 1, type: 'distribution', values: { column: column!.name } }
    : null;
}

/** One number, in one row, is the answer itself, such as this month's revenue. NULL shows as "No value". */
function suggestNumber({ columns, rows }: ChartData): NumberChartConfig | null {
  const [column] = columns;
  const [text] = rows[0] ?? [];
  if (columns.length !== 1 || rows.length !== 1 || !numericTypes.has(column!.type) || idName.test(column!.name)) {
    return null;
  }
  return text === null || parseNumber(text!) !== null ? { version: 1, type: 'number', value: { column: column!.name } } : null;
}

/**
 * The chart to start from for some results: one number, a distribution of a
 * lone column, a suggested series chart, or else a table of every column, which
 * suits any results, even none. So a query that has run always has a chart to
 * show and save.
 */
export function suggestOrTable(
  data: ChartData,
): NumberChartConfig | DistributionChartConfig | SeriesChartConfig | TableChartConfig {
  return (
    (data.rows.length > 0 ? (suggestNumber(data) ?? suggestDistribution(data) ?? suggestConfig(data)) : null) ?? {
      version: 1,
      type: 'table',
    }
  );
}
