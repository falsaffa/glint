import {
  AccordionChevron,
  ActionIcon,
  Alert,
  Box,
  Button,
  Card,
  Center,
  Code,
  Flex,
  Group,
  Loader,
  SegmentedControl,
  Select,
  Splitter,
  Stack,
  Text,
  Tooltip,
} from '@mantine/core';
import type { UseSplitterReturnValue } from '@mantine/hooks';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { useAppDispatch, useAppSelector } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import { useConnections } from '../connections/useConnections';
import { runDiscarded, runQuery, sqlChanged, viewChanged, type QueryFailure, type ResultView } from './querySlice';
import { countRows, ResultsTable } from './ResultsTable';
import { fetchSchema, type SchemaTable } from './schemaSlice';
import { SqlEditor } from './SqlEditor';

const QueryChart = lazy(() => import('./ChartPanels').then((module) => ({ default: module.QueryChart })));
const QueryChartEditor = lazy(() => import('./ChartPanels').then((module) => ({ default: module.QueryChartEditor })));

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
  return <Workspace connection={connection} connections={items} />;
}

/** The SQL on top and its results below, with the chart editor beside both. Together they fill the window. */
function Workspace({ connection, connections }: { connection: Connection; connections: Connection[] }) {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { sql, running, outcome, view } = useAppSelector((state) => state.query);
  const schema = useAppSelector((state) => state.schema);
  const [sqlHidden, setSqlHidden] = useState(false);
  const splitter = useRef<UseSplitterReturnValue>(null);
  const abort = useRef<(() => void) | null>(null);
  const tables = schema.connectionId === connection.id ? schema.tables : null;

  useEffect(() => {
    void dispatch(fetchSchema(connection.id));
  }, [dispatch, connection.id, connection.syncedAt]);

  // Leaving the page or switching database cancels the query and clears the
  // results, so they never appear under another database's name.
  useEffect(
    () => () => {
      abort.current?.();
      dispatch(runDiscarded());
    },
    [dispatch, connection.id],
  );

  function run() {
    if (running || !sql.trim()) {
      return;
    }
    const request = dispatch(runQuery({ connectionId: connection.id, sql }));
    abort.current = () => request.abort();
  }

  return (
    <Stack
      gap="sm"
      mih={480}
      h={{ md: 'calc(100dvh - var(--app-shell-header-offset, 0rem) - 2 * var(--mantine-spacing-md))' }}
    >
      <Group gap="xs">
        <Text component="label" htmlFor="database" size="sm" fw={500}>
          Database
        </Text>
        <Select
          id="database"
          data={connections.map((c) => ({ value: c.id, label: c.name }))}
          value={connection.id}
          allowDeselect={false}
          onChange={(id) => void navigate(`/query/${id}`)}
        />
      </Group>
      {/* On narrow screens, the chart editor goes below the rest. */}
      <Flex direction={{ base: 'column-reverse', md: 'row' }} gap="md" flex={1} mih={0}>
        {view === 'chart' && (
          <Box flex="none" w={{ md: '33.333%' }}>
            <Suspense fallback={<Loading label="Loading the chart editor" />}>
              <QueryChartEditor />
            </Suspense>
          </Box>
        )}
        <Splitter
          orientation="vertical"
          flex={{ md: 1 }}
          miw={0}
          // A narrow page scrolls, so this can't take its height from the page.
          h={{ base: '85dvh', md: 'auto' }}
          lineSize={12}
          splitterRef={splitter}
          onCollapseChange={(_, collapsed) => setSqlHidden(collapsed)}
          getHandleProps={() => ({ 'aria-label': 'Resize the SQL' })}
        >
          {/* Hidden rather than removed, so the editor keeps its cursor and undo history. */}
          <Splitter.Pane id="sql" defaultSize={50} min={15} collapsible inert={sqlHidden} style={{ overflow: 'hidden' }}>
            <SqlEditor
              value={sql}
              tables={tables ?? noTables}
              onChange={(value) => dispatch(sqlChanged(value))}
              onRun={run}
            />
          </Splitter.Pane>
          <Splitter.Pane defaultSize={50} min={25} style={{ overflow: 'hidden' }}>
            <Stack gap="sm" h="100%">
              <Group gap="sm">
                <Tooltip label={sqlHidden ? 'Show the SQL' : 'Hide the SQL'}>
                  <ActionIcon
                    variant="default"
                    size="input-sm"
                    aria-label="SQL editor"
                    aria-expanded={!sqlHidden}
                    aria-controls="sql"
                    onClick={() => splitter.current?.toggleCollapse(0)}
                  >
                    <AccordionChevron size={16} style={{ transform: sqlHidden ? undefined : 'rotate(180deg)' }} />
                  </ActionIcon>
                </Tooltip>
                <Button onClick={run} loading={running !== null} disabled={!sql.trim()}>
                  Run
                </Button>
                {running !== null && (
                  <Button variant="default" onClick={() => abort.current?.()}>
                    Cancel
                  </Button>
                )}
                <Text size="sm" c="dimmed">
                  {outcome?.kind === 'result' && running === null
                    ? `${countRows(outcome.result)} in ${(outcome.result.durationMs / 1000).toFixed(2)} s`
                    : '⌘ or Ctrl + Enter also runs the query'}
                </Text>
                <SegmentedControl
                  ml="auto"
                  aria-label="View results as"
                  data={[
                    { value: 'table', label: 'Table' },
                    { value: 'chart', label: 'Chart' },
                  ]}
                  value={view}
                  onChange={(value) => dispatch(viewChanged(value as ResultView))}
                />
              </Group>
              <Box flex={1} mih={0} style={{ overflow: 'auto' }}>
                <Results />
              </Box>
            </Stack>
          </Splitter.Pane>
        </Splitter>
      </Flex>
    </Stack>
  );
}

function Results() {
  const { running, outcome, view } = useAppSelector((state) => state.query);

  if (outcome?.kind === 'result') {
    return (
      <Box h="100%" opacity={running ? 0.4 : 1} aria-busy={running !== null}>
        {view === 'table' ? (
          <ResultsTable key={outcome.id} result={outcome.result} />
        ) : (
          <Suspense fallback={<Loading label="Loading the chart" />}>
            <QueryChart />
          </Suspense>
        )}
      </Box>
    );
  }
  if (running) {
    return <Loading label="Running the query" />;
  }
  if (outcome?.kind === 'failure') {
    return <Failure failure={outcome.failure} />;
  }
  return (
    <Center h="100%">
      <Text c="dimmed">{outcome ? 'Query cancelled.' : 'Run a query to see its results. Queries are read-only.'}</Text>
    </Center>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <Center h="100%">
      <Loader aria-label={label} />
    </Center>
  );
}

function Failure({ failure: { message, at, detail, hint } }: { failure: QueryFailure }) {
  return (
    <Alert color="red" title="The query didn't run">
      <Stack gap="xs">
        <Code block>{message}</Code>
        {at && (
          <Text size="sm">
            Line {at.line}, column {at.column}
          </Text>
        )}
        {detail && <Text size="sm">{detail}</Text>}
        {hint && <Text size="sm">Hint: {hint}</Text>}
      </Stack>
    </Alert>
  );
}
