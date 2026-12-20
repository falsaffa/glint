import { Alert, Button, Card, Code, Grid, Group, Loader, Select, Stack, Text } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { schemaClient } from '../../api/clients';
import { useAppDispatch, useAppSelector } from '../../store';
import { fetchConnections, type Connection } from '../connections/connectionsSlice';
import { SyncStatus } from '../connections/SyncStatus';
import { useConnections } from '../connections/useConnections';
import { runDiscarded, runQuery, sqlChanged } from './querySlice';
import { ResultsTable } from './ResultsTable';
import { SchemaBrowser } from './SchemaBrowser';
import { fetchSchema, type SchemaTable } from './schemaSlice';
import { SqlEditor } from './SqlEditor';

const noTables: SchemaTable[] = [];

export function QueryPage() {
  const { connectionId } = useParams();
  const { items, error } = useConnections();

  if (items === null) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Loading connections" />;
  }
  const connection = items.find((c) => c.id === connectionId) ?? items[0];
  if (!connection) {
    return (
      <Card withBorder maw={560}>
        <Stack align="flex-start">
          <Text>Connect a Postgres database to start querying.</Text>
          <Button component={Link} to="/connections/new">
            Add connection
          </Button>
        </Stack>
      </Card>
    );
  }
  return <Workspace key={connection.id} connection={connection} connections={items} />;
}

function Workspace({ connection, connections }: { connection: Connection; connections: Connection[] }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { sql, running, outcome } = useAppSelector((state) => state.query);
  const schema = useAppSelector((state) => state.schema);
  const abort = useRef<(() => void) | null>(null);
  const tables = schema.connectionId === connection.id ? schema.tables : null;

  useEffect(() => {
    void dispatch(fetchSchema(connection.id));
  }, [dispatch, connection.id, connection.syncedAt]);

  // Leaving the page or switching database cancels the query.
  useEffect(
    () => () => {
      abort.current?.();
      dispatch(runDiscarded());
    },
    [dispatch],
  );

  function run() {
    if (running || !sql.trim()) {
      return;
    }
    const request = dispatch(runQuery({ connectionId: connection.id, sql }));
    abort.current = () => request.abort();
  }

  async function refreshSchema() {
    // A failure to start shows up as an unchanged status once this reloads.
    await schemaClient.syncSchema({ connectionId: connection.id }).catch(() => {});
    await dispatch(fetchConnections());
  }

  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 3 }}>
        <Stack gap="sm">
          <Select
            label="Database"
            data={connections.map((c) => ({ value: c.id, label: c.name }))}
            value={connection.id}
            allowDeselect={false}
            onChange={(id) => void navigate(`/query/${id}`)}
          />
          <SyncStatus connection={connection} />
          <Button
            size="compact-sm"
            variant="default"
            disabled={connection.sync === 'syncing'}
            onClick={() => void refreshSchema()}
          >
            Refresh schema
          </Button>
          {schema.error && <Alert color="red">{schema.error}</Alert>}
          {tables && connection.syncedAt !== null && <SchemaBrowser tables={tables} />}
        </Stack>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 9 }}>
        <Stack>
          <SqlEditor
            value={sql}
            tables={tables ?? noTables}
            onChange={(value) => dispatch(sqlChanged(value))}
            onRun={run}
          />
          <Group>
            <Button onClick={run} loading={running !== null} disabled={!sql.trim()}>
              Run
            </Button>
            {running !== null && (
              <Button variant="default" onClick={() => abort.current?.()}>
                Cancel
              </Button>
            )}
            <Text size="sm" c="dimmed">
              ⌘ or Ctrl + Enter runs the query. Queries are read-only.
            </Text>
          </Group>
          {outcome?.kind === 'cancelled' && <Text c="dimmed">Query cancelled.</Text>}
          {outcome?.kind === 'failure' && (
            <Alert color="red" title="The query didn't run">
              <Stack gap="xs">
                <Code block>{outcome.failure.message}</Code>
                {outcome.failure.at && (
                  <Text size="sm">
                    Line {outcome.failure.at.line}, column {outcome.failure.at.column}
                  </Text>
                )}
                {outcome.failure.detail && <Text size="sm">{outcome.failure.detail}</Text>}
                {outcome.failure.hint && <Text size="sm">Hint: {outcome.failure.hint}</Text>}
              </Stack>
            </Alert>
          )}
          {outcome?.kind === 'result' && <ResultsTable result={outcome.result} />}
        </Stack>
      </Grid.Col>
    </Grid>
  );
}
