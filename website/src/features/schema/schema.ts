import type { SchemaTable, TableName } from '../query/schemaSlice';

/** A table's whole name, such as "public.orders", as the address and references have it. */
export const fullName = ({ schema, name }: TableName) => `${schema}.${name}`;

/** A table's name as people read it, without the schema that Postgres looks in anyway. */
export const shortName = (table: TableName) => (table.schema === 'public' ? table.name : fullName(table));

/** What a primary key means in ClickHouse, where people would expect it to be unique. */
export const clickHouseKey = 'Primary key. ClickHouse sorts by it, and rows can share one.';

export interface Reference {
  table: TableName;
  column: string;
}

/** The columns that a column refers to. Usually none or one, but it can be in several foreign keys. */
export function referencesOf(table: SchemaTable, column: string): Reference[] {
  return table.foreignKeys.flatMap((key) =>
    key.columns.flatMap((name, i) => (name === column ? [{ table: key.target, column: key.targetColumns[i]! }] : [])),
  );
}

/** The columns that refer to each table, by the table's whole name. */
export function referrers(tables: SchemaTable[]): Map<string, Reference[]> {
  const found = new Map<string, Reference[]>();
  for (const { schema, name, foreignKeys } of tables) {
    for (const key of foreignKeys) {
      const target = fullName(key.target);
      const list = found.get(target) ?? [];
      list.push(...key.columns.map((column) => ({ table: { schema, name }, column })));
      found.set(target, list);
    }
  }
  return found;
}

export interface Match {
  table: SchemaTable;
  /** The columns whose names match. Empty when nothing is searched for. */
  columns: string[];
}

/** How a search is compared: in lowercase, without spaces around it. */
export const toWanted = (text: string) => text.trim().toLowerCase();

/** The tables whose names, or a column's name, have `wanted` in them, in the order they came in. */
export function findTables(tables: SchemaTable[], wanted: string): Match[] {
  if (!wanted) {
    return tables.map((table) => ({ table, columns: [] }));
  }
  return tables.flatMap((table) => {
    const columns = table.columns.filter(({ name }) => name.toLowerCase().includes(wanted)).map(({ name }) => name);
    return columns.length > 0 || fullName(table).toLowerCase().includes(wanted) ? [{ table, columns }] : [];
  });
}

/** At most this many tables open to show a column the search found: a short search can find one in nearly every table. */
const maxOpened = 10;

/** The tables to open so that the columns a search found show. */
export const openedBy = (matches: Match[]) =>
  matches
    .filter(({ columns }) => columns.length > 0)
    .slice(0, maxOpened)
    .map(({ table }) => table.id);
