import type { Language } from '../query/languages';
import type { SchemaTable, TableName } from '../query/schemaSlice';

/** A table's whole name, such as "public.orders", as the address and references have it. */
export const fullName = ({ schema, name }: TableName) => `${schema}.${name}`;

/** A table's name as people read it, without the schema that Postgres looks in anyway, or MongoDB's only one. */
export const shortName = (table: TableName, language: Language) =>
  table.schema === 'public' || language.namesWithoutSchema ? table.name : fullName(table);

/** How many of the sampled documents have a field, where one in a few is never said to be in none. */
export function seenShare(seen: number): string {
  return seen > 0 && seen < 0.01 ? 'under 1%' : `${Math.round(seen * 100)}%`;
}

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

export interface Results {
  items: { table: SchemaTable; column?: string }[];
  /** How many others there are. */
  more: number;
}

/** What the search lists on the diagram: tables first, the closest names before others, and then columns. */
export function listResults(tables: SchemaTable[], wanted: string, most = 20): Results {
  const matches = findTables(tables, wanted);
  const closeness = (name: string) => (name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2);
  const close = ({ table }: Match) => closeness(table.name.toLowerCase());
  const items = [
    ...matches
      .filter(({ table }) => fullName(table).toLowerCase().includes(wanted))
      .sort((a, b) => close(a) - close(b))
      .map(({ table }) => ({ table })),
    ...matches
      .flatMap(({ table, columns }) => columns.map((column) => ({ table, column })))
      .sort((a, b) => closeness(a.column.toLowerCase()) - closeness(b.column.toLowerCase())),
  ];
  return { items: items.slice(0, most), more: Math.max(0, items.length - most) };
}

/** The most tables the diagram draws at once. More is a picture nobody can read, and slow to move. */
export const mostDrawn = 150;

export interface Drawing {
  tables: SchemaTable[];
  /** Set when there are too many to draw, and these are one table and those connected to it. */
  around: { table: SchemaTable; /** Connected to it, but one too many to draw. */ left: number } | null;
}

/**
 * What the diagram draws: all the tables, or, with too many, the chosen one and
 * those directly connected to it. Null when there are too many and none is chosen.
 */
export function toDraw(tables: SchemaTable[], chosen: string | null): Drawing | null {
  if (tables.length <= mostDrawn) {
    return { tables, around: null };
  }
  const center = tables.find((table) => fullName(table) === chosen);
  if (!center) {
    return null;
  }
  const targets = new Set(center.foreignKeys.map(({ target }) => fullName(target)));
  const connected = tables.filter(
    (table) =>
      table !== center &&
      (targets.has(fullName(table)) || table.foreignKeys.some(({ target }) => fullName(target) === chosen)),
  );
  const shown = connected.slice(0, mostDrawn - 1);
  return { tables: [center, ...shown], around: { table: center, left: connected.length - shown.length } };
}

/** How many foreign keys join a table that's drawn to one that isn't. */
export function leadingOut(all: SchemaTable[], drawn: SchemaTable[]): number {
  const names = new Set(drawn.map(fullName));
  return all.reduce(
    (count, table) =>
      count + table.foreignKeys.filter(({ target }) => names.has(fullName(table)) !== names.has(fullName(target))).length,
    0,
  );
}
