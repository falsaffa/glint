import { Button, Card, Group, Loader, MultiSelect, ScrollArea, Select, Stack, Text, TextInput, VisuallyHidden } from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router';

import { schemaClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { HeaderIconButton } from '../../components/HeaderIconButton';
import { RefreshIcon, SearchIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { AddConnection } from '../connections/AddConnection';
import { fetchConnections, type Connection } from '../connections/connectionsSlice';
import { useConnections } from '../connections/useConnections';
import { timeAgo } from '../notifications/look';
import { fetchSchema, type SchemaTable, type TableName } from '../query/schemaSlice';
import { useIsAdmin } from '../session/useIsAdmin';
import { useRole } from '../session/useRole';
import { findTables, fullName, referrers, toWanted } from './schema';
import { SchemaTables } from './SchemaTables';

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
    <SchemaView key={connection.id} connection={connection} picker={picker} />
  ) : (
    <Stack align="flex-start">
      {picker}
      <Callout kind="warning" title="This database isn’t here">
        Its connection was deleted, or you can’t query it. Choose another, or ask an admin.
      </Callout>
    </Stack>
  );
}

/** What each kind of database calls its groups of tables. */
const schemaWords: Record<Connection['kind'], string> = {
  postgres: 'schemas',
  bigquery: 'datasets',
  clickhouse: 'databases',
};

const noTables: SchemaTable[] = [];

function SchemaView({ connection, picker }: { connection: Connection; picker: ReactNode }) {
  const dispatch = useAppDispatch();
  const schema = useAppSelector((state) => state.schema);
  const [search, setSearch] = useSearchParams();
  const [text, setText] = useState('');
  const [schemas, setSchemas] = useState<string[]>([]);
  const box = useRef<HTMLInputElement>(null);
  useHotkeys([['/', () => box.current?.focus()]]);

  const { id, syncedAt, sync, syncError, kind } = connection;
  useEffect(() => {
    void dispatch(fetchSchema(id));
  }, [dispatch, id, syncedAt]);

  const loaded = schema.connectionId === id && syncedAt !== null ? schema.tables : null;
  const tables = loaded ?? noTables;
  // The box shows each key at once, and the list catches up when there's time.
  const wanted = useDeferredValue(toWanted(text));
  const names = useMemo(() => [...new Set(tables.map((table) => table.schema))].sort(), [tables]);
  const matches = useMemo(
    () => findTables(schemas.length > 0 ? tables.filter((table) => schemas.includes(table.schema)) : tables, wanted),
    [tables, schemas, wanted],
  );
  const referredBy = useMemo(() => referrers(tables), [tables]);

  const withTable = (table: string | null) => {
    const next = new URLSearchParams(search);
    if (table) {
      next.set('table', table);
    } else {
      next.delete('table');
    }
    return next;
  };
  const onFollow = (table: TableName) => {
    if (!matches.some((match) => fullName(match.table) === fullName(table))) {
      setText('');
      setSchemas([]);
    }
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
        <TextInput
          ref={box}
          w={{ base: '100%', xs: 300 }}
          aria-label="Find a table or column"
          aria-keyshortcuts="/"
          placeholder="Find a table or column"
          leftSection={<SearchIcon size={16} />}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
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
            {counted(matches.length, tables.length)}
          </Text>
        )}
        <Freshness connection={connection} />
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
      {loaded && (
        <ScrollArea flex={1} mih={0} type="auto" offsetScrollbars>
          {matches.length === 0 ? (
            <Text size="sm" c="dimmed">
              {tables.length === 0 ? 'This connection’s user can’t read any tables in this database.' : 'Nothing matches.'}
            </Text>
          ) : (
            <SchemaTables
              matches={matches}
              wanted={wanted}
              referredBy={referredBy}
              chosen={search.get('table')}
              onChoose={(table) => setSearch(withTable(table), { replace: true })}
              linkTo={(table) => ({ search: withTable(fullName(table)).toString() })}
              onFollow={onFollow}
            />
          )}
        </ScrollArea>
      )}
    </Stack>
  );
}

function counted(found: number, all: number) {
  const tables = all === 1 ? '1 table' : `${all.toLocaleString()} tables`;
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
    <Group gap={4} ml="auto" wrap="nowrap">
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
