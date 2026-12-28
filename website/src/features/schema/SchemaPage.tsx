import {
  Box,
  Button,
  Card,
  Center,
  Group,
  Loader,
  MultiSelect,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Text,
  VisuallyHidden,
} from '@mantine/core';
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';

import { schemaClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { HeaderIconButton } from '../../components/HeaderIconButton';
import { RefreshIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { AddConnection } from '../connections/AddConnection';
import { fetchConnections, type Connection } from '../connections/connectionsSlice';
import { useConnections } from '../connections/useConnections';
import { timeAgo } from '../notifications/look';
import { LanguageContext, languageOf, useLanguage } from '../query/languages';
import { fetchSchema, type SchemaTable, type TableName } from '../query/schemaSlice';
import { useIsAdmin } from '../session/useIsAdmin';
import { useRole } from '../session/useRole';
import { findTables, fullName, leadingOut, listResults, mostDrawn, referrers, shortName, toDraw, toWanted, type Match } from './schema';
import { SchemaSearch } from './SchemaSearch';
import { SchemaTables } from './SchemaTables';

const SchemaDiagram = lazy(() => import('./SchemaDiagram'));

/** What a connection has in it, at /schema/{connection}: its tables, their columns, and how they refer to each other. */
export function SchemaPage() {
  const { connectionId } = useParams();
  const role = useRole();
  const { items, error } = useConnections();
  // The one last looked at, here or in the chart editor.
  const last = useAppSelector((state) => state.schema.connectionId);
  const navigate = useNavigate();

  if (role === 'viewer') {
    return (
      <Callout kind="info" title="Viewers don’t see schemas" maw={560}>
        You can open the charts and dashboards shared with you from Browse. To see what’s in a database, ask an admin for
        the Editor role.
      </Callout>
    );
  }
  if (items === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading connections" />;
  }
  const first = items.find(({ id }) => id === last) ?? items[0];
  if (!first) {
    return (
      <Card withBorder maw={560}>
        <Stack align="flex-start">
          {role === 'admin' && <Text>Connect a database to see what’s in it.</Text>}
          <AddConnection />
        </Stack>
      </Card>
    );
  }
  if (!connectionId) {
    return <Navigate to={`/schema/${first.id}`} replace />;
  }
  const connection = items.find(({ id }) => id === connectionId) ?? null;
  const picker = (
    <Select
      aria-label="Database"
      data={items.map(({ id, name }) => ({ value: id, label: name }))}
      value={connection?.id ?? null}
      placeholder="Choose a database"
      allowDeselect={false}
      onChange={(id) => id && void navigate(`/schema/${id}`)}
    />
  );
  return connection ? (
    // The search and the rest are about one connection.
    <LanguageContext value={languageOf(connection)}>
      <SchemaView key={connection.id} connection={connection} picker={picker} />
    </LanguageContext>
  ) : (
    <Stack align="flex-start">
      {picker}
      <Callout kind="warning" title="This database isn’t here">
        Its connection was deleted, or you can’t query it. Choose another, or ask an admin.
      </Callout>
    </Stack>
  );
}

type View = 'diagram' | 'tables';

/** What each kind of database calls its groups of tables. */
const schemaWords: Record<Connection['kind'], string> = {
  postgres: 'schemas',
  bigquery: 'datasets',
  clickhouse: 'databases',
  mongodb: 'databases',
};

/** The kinds that never have foreign keys. */
const withoutForeignKeys: Partial<Record<Connection['kind'], string>> = { clickhouse: 'ClickHouse', mongodb: 'MongoDB' };

const noTables: SchemaTable[] = [];

function SchemaView({ connection, picker }: { connection: Connection; picker: ReactNode }) {
  const dispatch = useAppDispatch();
  const language = useLanguage();
  const schema = useAppSelector((state) => state.schema);
  const [search, setSearch] = useSearchParams();
  const [text, setText] = useState('');
  const [schemas, setSchemas] = useState<string[]>([]);

  const { id, syncedAt, sync, syncError, kind } = connection;
  useEffect(() => {
    void dispatch(fetchSchema(id));
  }, [dispatch, id, syncedAt]);

  const loaded = schema.connectionId === id && syncedAt !== null ? schema.tables : null;
  const tables = loaded ?? noTables;
  // The box shows each key at once, and the list catches up when there's time.
  const wanted = useDeferredValue(toWanted(text));
  const names = useMemo(() => [...new Set(tables.map((table) => table.schema))].sort(), [tables]);
  // Those in the chosen schemas.
  const within = useMemo(
    () => (schemas.length > 0 ? tables.filter((table) => schemas.includes(table.schema)) : tables),
    [tables, schemas],
  );
  const matches = useMemo(() => findTables(within, wanted), [within, wanted]);
  const referredBy = useMemo(() => referrers(tables), [tables]);

  // Without foreign keys there's no picture to see, so it opens on the list.
  const asked = search.get('view');
  const view: View =
    asked === 'diagram' || asked === 'tables' ? asked : tables.some((table) => table.foreignKeys.length > 0) ? 'diagram' : 'tables';
  const chosen = search.get('table');
  const results = useMemo(() => (view === 'diagram' ? listResults(tables, wanted) : null), [view, tables, wanted]);

  const withTable = (table: string | null) => {
    const next = new URLSearchParams(search);
    if (table) {
      next.set('table', table);
    } else {
      next.delete('table');
    }
    return next;
  };
  const choose = (table: string | null) => {
    if (table !== chosen) {
      setSearch(withTable(table), { replace: true });
    }
  };
  const show = (next: View) => {
    const params = new URLSearchParams(search);
    params.set('view', next);
    return params;
  };
  /** Clears the search and the schemas if they leave a table out, so that it shows. */
  const uncover = (table: string) => {
    if (!matches.some((match) => fullName(match.table) === table)) {
      setText('');
      setSchemas([]);
    }
  };
  const follow = (from: string, to: string) => {
    uncover(to);
    // So that Back returns to the table with the reference.
    if (from !== chosen) {
      setSearch(withTable(from), { replace: true });
    }
    setSearch(withTable(to));
  };

  const readError = schema.connectionId === id ? schema.error : null;
  return (
    <Stack
      gap="sm"
      // Fills the window, so the search stays while the tables scroll.
      h="calc(100dvh - var(--app-shell-header-offset, 0rem) - 2 * var(--mantine-spacing-md))"
    >
      <VisuallyHidden>
        <h1>Schema</h1>
      </VisuallyHidden>
      <Group gap="sm">
        {picker}
        <SchemaSearch
          text={text}
          wanted={wanted}
          results={results}
          onChange={(value) => {
            setText(value);
            // What's found stands out next, rather than what was chosen before.
            choose(null);
          }}
          onPick={(table) => {
            if (!within.some((other) => fullName(other) === fullName(table))) {
              setSchemas([]);
            }
            choose(fullName(table));
          }}
        />
        {names.length > 1 && (
          <MultiSelect
            aria-label={`Only these ${schemaWords[kind]}`}
            placeholder={schemas.length === 0 ? `All ${schemaWords[kind]}` : undefined}
            data={names}
            value={schemas}
            onChange={setSchemas}
            searchable
            clearable
            miw={180}
            maw={420}
          />
        )}
        {loaded && loaded.length > 0 && (
          <Text size="sm" c="dimmed" aria-live="polite">
            {counted(matches.length, tables.length, language.tables)}
          </Text>
        )}
        <Group gap="sm" ml="auto" wrap="nowrap">
          <Freshness connection={connection} />
          {loaded && loaded.length > 0 && (
            <SegmentedControl
              aria-label="View the schema as"
              data={[
                { value: 'diagram', label: 'Diagram' },
                { value: 'tables', label: 'Tables' },
              ]}
              value={view}
              onChange={(next) => setSearch(show(next as View), { replace: true })}
            />
          )}
        </Group>
      </Group>
      {readError && <Callout kind="error">{readError}</Callout>}
      {sync === 'failed' && (
        <Callout kind={syncedAt === null ? 'error' : 'warning'} title="Glint couldn’t read this database’s schema">
          {syncError}
          {syncedAt !== null && ' What’s here is from the last time it could, and may be out of date.'}
        </Callout>
      )}
      {loaded === null && sync !== 'failed' && !readError && (
        <Group gap="xs">
          <Loader size="sm" aria-label="Loading the schema" />
          {syncedAt === null && <Text size="sm">Reading what’s in this database for the first time</Text>}
        </Group>
      )}
      {loaded && loaded.length > 0 && view === 'diagram' && (
        <DiagramView
          kind={kind}
          all={tables}
          tables={within}
          found={wanted ? matches : null}
          wanted={wanted}
          chosen={chosen}
          onChoose={choose}
          onFollow={follow}
        />
      )}
      {loaded && (loaded.length === 0 || view === 'tables') && (
        <ScrollArea flex={1} mih={0} type="auto" offsetScrollbars>
          {matches.length === 0 ? (
            <Text size="sm" c="dimmed">
              {tables.length === 0 ? `This connection’s user can’t read any ${language.tables} in this database.` : 'Nothing matches.'}
            </Text>
          ) : (
            <SchemaTables
              matches={matches}
              wanted={wanted}
              referredBy={referredBy}
              chosen={chosen}
              onChoose={choose}
              linkTo={(table) => ({ search: withTable(fullName(table)).toString() })}
              diagramOf={(table) => {
                const params = withTable(fullName(table));
                params.set('view', 'diagram');
                return { search: params.toString() };
              }}
              onFollow={(table: TableName) => uncover(fullName(table))}
            />
          )}
        </ScrollArea>
      )}
    </Stack>
  );
}

/** The diagram, with what to know about it: why it has no lines, or which tables it leaves out. */
function DiagramView({
  kind,
  all,
  tables,
  found,
  wanted,
  chosen,
  onChoose,
  onFollow,
}: {
  kind: Connection['kind'];
  /** Every table in the database. */
  all: SchemaTable[];
  /** Those in the chosen schemas. */
  tables: SchemaTable[];
  found: Match[] | null;
  wanted: string;
  chosen: string | null;
  onChoose: (table: string | null) => void;
  onFollow: (from: string, to: string) => void;
}) {
  const language = useLanguage();
  // The same picture until there's another to draw, since choosing a table in it changes only how it looks.
  const drawing = useMemo(() => toDraw(tables, tables.length > mostDrawn ? chosen : null), [tables, chosen]);
  const out = useMemo(() => (drawing ? leadingOut(all, drawing.tables) : 0), [all, drawing]);
  if (!drawing) {
    return (
      <Center flex={1} mih={0}>
        <Stack align="center" gap={6} maw={440} ta="center">
          <Text fw={600}>{tables.length.toLocaleString()} {language.tables} are too many for one picture</Text>
          <Text size="sm" c="dimmed">
            Find a table above to see it with those it connects to
            {new Set(all.map((table) => table.schema)).size > 1 && `, or choose some of the ${schemaWords[kind]}`}. The
            list of tables has them all.
          </Text>
        </Stack>
      </Center>
    );
  }
  const { around } = drawing;
  const notes = [
    around &&
      `${shortName(around.table, language)} and what it connects to, of ${tables.length.toLocaleString()} ${language.tables}. Choose another to go on to it.`,
    around && around.left > 0 && `${around.left.toLocaleString()} more connect to it than can be shown.`,
    out > 0 && (out === 1 ? '1 foreign key leads to a table that isn’t shown.' : `${out.toLocaleString()} foreign keys lead to tables that aren’t shown.`),
  ].filter(Boolean);
  return (
    <>
      {all.every((table) => table.foreignKeys.length === 0) && (
        <Callout kind="info">
          {withoutForeignKeys[kind] ? `${withoutForeignKeys[kind]} has no foreign keys` : 'This database doesn’t declare any foreign keys'},
          so Glint can’t tell how its {language.tables} connect.
        </Callout>
      )}
      {notes.length > 0 && (
        <Text size="sm" c="dimmed">
          {notes.join(' ')}
        </Text>
      )}
      <Box flex={1} mih={0}>
        <Suspense fallback={<Loader size="sm" aria-label="Loading the diagram" />}>
          <SchemaDiagram
            tables={drawing.tables}
            found={found}
            wanted={wanted}
            chosen={chosen}
            onChoose={onChoose}
            onFollow={onFollow}
          />
        </Suspense>
      </Box>
    </>
  );
}

/** What's found of all there is, in the database's own word for tables, which are all plural. */
function counted(found: number, all: number, word: string) {
  const tables = all === 1 ? `1 ${word.replace(/s$/, '')}` : `${all.toLocaleString()} ${word}`;
  return found === all ? tables : `${found.toLocaleString()} of ${tables}`;
}

/** When the schema was last read, which only admins can do again. */
function Freshness({ connection }: { connection: Connection }) {
  const dispatch = useAppDispatch();
  const isAdmin = useIsAdmin();
  const [now, setNow] = useState(() => Date.now());
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  async function refresh() {
    setAsking(true);
    setError(null);
    try {
      await schemaClient.syncSchema({ connectionId: connection.id });
    } catch (failure) {
      setError(errorMessage(failure));
    }
    // Which then keeps itself fresh until the sync is done.
    await dispatch(fetchConnections());
    setAsking(false);
  }

  const { sync, syncedAt } = connection;
  const syncing = sync === 'syncing';
  const ago = syncedAt === null ? null : timeAgo(syncedAt, now);
  return (
    <Group gap={4} wrap="nowrap">
      {error && (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      )}
      {(syncing || ago) && (
        <Text size="sm" c="dimmed" title={syncedAt === null ? undefined : new Date(syncedAt).toLocaleString()}>
          {syncing ? 'Refreshing' : `Refreshed ${ago!.replace(/^(Just|Yesterday)/, (word) => word.toLowerCase())}`}
        </Text>
      )}
      {isAdmin &&
        (syncedAt === null && sync === 'failed' ? (
          <Button size="compact-sm" variant="default" disabled={asking} onClick={() => void refresh()}>
            Try again
          </Button>
        ) : (
          <HeaderIconButton
            label="Refresh schema"
            icon={RefreshIcon}
            disabled={asking || syncing}
            onClick={() => void refresh()}
          />
        ))}
    </Group>
  );
}
