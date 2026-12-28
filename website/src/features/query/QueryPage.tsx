import {
  AccordionChevron,
  ActionIcon,
  Box,
  Button,
  Card,
  Center,
  Code,
  Flex,
  Group,
  Loader,
  ScrollArea,
  SegmentedControl,
  Splitter,
  Stack,
  Tabs,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useHotkeys, useMediaQuery, useReducedMotion, type UseSplitterReturnValue } from '@mantine/hooks';
import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';

import { chartClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { Selection } from '../../components/CodeEditor';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import { BackLink, BackToFolder } from '../../components/BackLink';
import { BookmarkButton } from '../bookmarks/BookmarkButton';
import { ShareButton } from '../folders/ShareButton';
import { atLeast } from '../folders/foldersSlice';
import { useRole } from '../session/useRole';
import { AddConnection } from '../connections/AddConnection';
import { useConnections } from '../connections/useConnections';
import { valuesFromSearch, writeValuesToAddress } from '../filters/address';
import { FilterBar } from '../filters/FilterBar';
import { FiltersTab, type Highlight } from '../filters/FiltersTab';
import { filterRequest, runRequest } from '../filters/request';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { useRecordOpened } from '../search/useRecordOpened';
import { ChartDescription, ChartHeading } from './ChartHeading';
import type { EditableSql } from './ChartPanels';
import { ConnectionPanel } from './ConnectionPanel';
import { ContextHint } from './ContextHint';
import { LeaveGuard } from './LeaveGuard';
import {
  chartOpened,
  connectionChanged,
  filterValuesLoaded,
  findFilters,
  newChartStarted,
  runDiscarded,
  runQuery,
  runRequested,
  shownChartOpened,
  sqlChanged,
  viewChanged,
  type QueryFailure,
  type ResultView,
} from './querySlice';
import { LanguageContext, languageOf } from './languages';
import { ResultsTable } from './ResultsTable';
import { fetchSchema, type SchemaTable } from './schemaSlice';
import { stageSpans } from './pipeline';
import { SqlEditor } from './SqlEditor';
import { StepStrip } from './StepStrip';
import { useMultiStep, useSteps } from './useSteps';

const QueryChart = lazy(() => import('./ChartPanels').then((module) => ({ default: module.QueryChart })));
const QueryChartEditor = lazy(() =>
  import('./ChartPanels').then((module) => ({
    default: module.QueryChartEditor,
  })),
);

const QueryAnalysis = lazy(() => import('./ChartPanels').then((module) => ({ default: module.QueryAnalysis })));

const SaveControls = lazy(() => import('./SaveControls'));

const noTables: SchemaTable[] = [];

/** A new chart, at /query, with the database in the address. */
export function QueryPage() {
  const { connectionId } = useParams();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { state } = useLocation();
  const store = useAppStore();
  const saved = useAppSelector((state) => state.query.saved);
  const { items, error } = useConnections();
  const role = useRole();

  // Coming here from a saved chart, a dashboard's, or an AI app's, starts a new one. Only on
  // arrival: saving here makes a saved chart, and then opens it.
  useEffect(() => {
    const { saved, editing, shown } = store.getState().query;
    if (saved || editing || shown) {
      dispatch(newChartStarted());
    }
  }, [store, dispatch]);

  if (saved) {
    return null;
  }
  if (role === 'viewer') {
    return (
      <Callout kind="info" title="Viewers don’t write queries" maw={560}>
        You can open the charts and dashboards shared with you from Browse. To write queries, ask an admin for the
        Editor role.
      </Callout>
    );
  }
  if (items === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Loading connections" />;
  }
  const connection = items.find((c) => c.id === connectionId) ?? items[0];
  if (!connection) {
    return (
      <Card withBorder maw={560}>
        <Stack align="flex-start">
          {role === 'admin' && <Text>Connect a database to start querying.</Text>}
          <AddConnection />
        </Stack>
      </Card>
    );
  }
  return (
    <Workspace
      connection={connection}
      connections={items}
      // The state has the folder the chart was started from.
      onConnectionChange={(id) => void navigate(`/query/${id}`, { state })}
    />
  );
}

/** A saved chart, at /charts/{id}. It runs its query as soon as it opens. */
export function SavedChartPage() {
  const { chartId = '' } = useParams();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const saved = useAppSelector((state) => state.query.saved);
  const connectionId = useAppSelector((state) => state.query.connectionId);
  const { items, error } = useConnections();
  const [failure, setFailure] = useState<{ chartId: string; message: string } | null>(null);

  useRecordOpened(SearchKind.CHART, saved?.id === chartId ? chartId : null);

  const location = useLocation();
  // Saving lands here with fresh results, which needn't run again.
  const justSaved = (location.state as { justSaved?: boolean } | null)?.justSaved === true;

  // Each time the chart opens, it runs its query. A chart that's still loaded,
  // say after a visit to Browse, keeps any changes and runs again.
  useEffect(() => {
    if (store.getState().query.saved?.id === chartId) {
      if (!justSaved) {
        dispatch(runRequested());
      }
      return;
    }
    const opening = new AbortController();
    void (async () => {
      try {
        // The chart code checks and upgrades the config.
        const [{ chart }, { openChart }] = await Promise.all([
          chartClient.getChart({ id: chartId }, { signal: opening.signal }),
          import('./saving'),
        ]);
        if (opening.signal.aborted) {
          return;
        }
        const opened = openChart(chart!);
        if (opened.ok) {
          dispatch(chartOpened(opened.saved));
          // A link can choose the filters' periods.
          dispatch(filterValuesLoaded(valuesFromSearch(window.location.search)));
        } else {
          setFailure({ chartId, message: `This chart can’t be opened. ${opened.message}` });
        }
      } catch (problem) {
        if (!opening.signal.aborted) {
          setFailure({ chartId, message: errorMessage(problem) });
        }
      }
    })();
    return () => opening.abort();
    // A new visit to the same chart, such as from Browse, has a new key.
  }, [chartId, location.key, justSaved, store, dispatch]);

  if (failure?.chartId === chartId) {
    return <NotOpened message={failure.message} />;
  }
  // Someone who can only view the chart gets neither the editor nor Save.
  if (saved?.id === chartId && !atLeast(saved.access, 'editor')) {
    return <ChartViewer />;
  }
  if (items === null || saved?.id !== chartId) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Opening the chart" />;
  }
  return (
    <Workspace
      connection={items.find((c) => c.id === connectionId) ?? null}
      connections={items}
      onConnectionChange={(id) => dispatch(connectionChanged(id))}
      locked={saved.connectionId !== null && !saved.canQuery}
    />
  );
}

/**
 * A chart an AI app showed the user without saving it, at /shown/{id}. It opens
 * in the editor as a new chart, and runs at once. The link works for 30 days.
 */
export function ShownChartPage() {
  const { shownId = '' } = useParams();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const openId = useAppSelector((state) => state.query.shown?.id);
  const connectionId = useAppSelector((state) => state.query.connectionId);
  const { items, error } = useConnections();
  const [failure, setFailure] = useState<{ shownId: string; message: string } | null>(null);
  const { key } = useLocation();

  useEffect(() => {
    // Still open, such as after a visit to Browse: it keeps any changes, and runs again.
    if (store.getState().query.shown?.id === shownId) {
      dispatch(runRequested());
      return;
    }
    const opening = new AbortController();
    void (async () => {
      try {
        const [{ chart }, { draftFromStored }] = await Promise.all([
          chartClient.getShownChart({ id: shownId }, { signal: opening.signal }),
          import('./saving'),
        ]);
        if (opening.signal.aborted) {
          return;
        }
        const { name, connectionId, query: sql, config } = chart!;
        const opened = draftFromStored(config);
        if (opened.ok) {
          dispatch(shownChartOpened({ id: shownId, name, connectionId, sql, draft: opened.draft }));
        } else {
          setFailure({ shownId, message: `This chart can’t be opened. ${opened.message}` });
        }
      } catch (problem) {
        if (!opening.signal.aborted) {
          setFailure({ shownId, message: errorMessage(problem) });
        }
      }
    })();
    return () => opening.abort();
  }, [shownId, key, store, dispatch]);

  if (failure?.shownId === shownId) {
    return <NotOpened message={failure.message} />;
  }
  if (items === null || openId !== shownId) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader aria-label="Opening the chart" />;
  }
  return (
    <Workspace
      connection={items.find((c) => c.id === connectionId) ?? null}
      connections={items}
      onConnectionChange={(id) => dispatch(connectionChanged(id))}
    />
  );
}

/** Why a chart's link doesn't open it. */
function NotOpened({ message }: { message: string }) {
  return (
    <Callout kind="error" title="The chart didn’t open" maw={560}>
      <Stack align="flex-start" gap="sm">
        <Text size="sm">{message}</Text>
        <Button component={Link} to="/browse" variant="default" size="xs">
          Browse charts
        </Button>
      </Stack>
    </Callout>
  );
}

interface WorkspaceProps {
  /** Null for a saved chart whose connection was deleted. */
  connection: Connection | null;
  connections: Connection[];
  onConnectionChange: (id: string) => void;
  /**
   * For a dashboard's or a context entry's chart: what goes where Save does. The
   * dashboard or the entry asks before leaving.
   */
  dashboardControls?: ReactNode;
  /** In place of the chart's own name and description, which a metric's or an attached chart doesn't have. */
  title?: ReactNode;
  /** Shown above the chart's title, such as which dashboard the chart belongs to. */
  above?: ReactNode;
  /** Shown under the filter bar, such as an offer to change a value. onChange runs the chart again. */
  underFilters?: ComponentType<{ onChange: () => void }>;
  /**
   * The user can't query the chart's database, so its SQL and database can't
   * change. The rest can, and it runs as saved, which needs no Can query.
   */
  locked?: boolean;
}

/** The step a run stops after, if the query, shown as steps, still has it. */
function stoppingAt(step: number | null, query: string | null): number | null {
  const spans = query === null ? null : stageSpans(query);
  return step !== null && spans && spans.length >= step ? step : null;
}

/** The chart editor on the left, and the SQL above its results on the right. Together they fill the window. */
export function Workspace({
  connection,
  connections,
  onConnectionChange,
  dashboardControls,
  title,
  above,
  underFilters: UnderFilters,
  locked = false,
}: WorkspaceProps) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const [highlight, setHighlight] = useState<Highlight>(null);
  const { sql, running, view, runOnOpen, saved, shown, editing, forMetric } = useAppSelector((state) => state.query);
  const schema = useAppSelector((state) => state.schema);
  const [sqlHidden, setSqlHidden] = useState(false);
  // A new chart opens on its database, to choose it and find tables to query. An
  // existing one, saved, on a dashboard, in a context entry, or from an AI app, opens on how it's drawn, unless its
  // database was deleted and another must be chosen.
  const existing =
    saved !== null ||
    shown !== null ||
    (editing !== null && editing.chartId !== null && !editing.fresh) ||
    (forMetric && sql !== '');
  const [tab, setTab] = useState<LeftTab>(existing && connection ? 'visualization' : 'connection');
  const [resizing, setResizing] = useState(false);
  const reduceMotion = useReducedMotion();
  const wide = useMediaQuery('(min-width: 62em)', true, {
    getInitialValueInEffect: false,
  });
  const splitter = useRef<UseSplitterReturnValue>(null);
  const abort = useRef<(() => void) | null>(null);
  const tables = connection && schema.connectionId === connection.id ? schema.tables : null;
  const { kind, database } = connection ?? { kind: 'postgres', database: '' };
  // The same one each time, since the editor starts over with another.
  const language = useMemo(() => languageOf({ kind, database }), [kind, database]);
  // A locked chart's database isn't among those the user can query, but it still runs there as saved.
  const lockedConnection = useAppSelector((state) => (locked ? state.query.connectionId : null));
  const connectionId = connection?.id ?? lockedConnection;
  // Only a database the user can query has its schema read, or its filters found with it.
  const queryableId = connection?.id ?? null;

  const syncedAt = connection?.syncedAt;
  // A MongoDB pipeline's steps, for those who show them.
  const [multiStep] = useMultiStep();
  const stepsOn = language.hasSteps === true && multiStep;
  const steps = useSteps(queryableId, sql, stepsOn);
  const [selection, setSelection] = useState<Selection | null>(null);
  // The step that runs stop after, for this viewing only. A ref too, for runs started from effects.
  const [chosenStop, setChosenStop] = useState<number | null>(null);
  const stopAfterRef = useRef<number | null>(null);
  const setStopAfter = (step: number | null) => {
    stopAfterRef.current = step;
    setChosenStop(step);
  };
  const spans = stepsOn ? stageSpans(sql) : null;
  // It holds only while the steps are shown and the query still has that step.
  const stopAfter = stoppingAt(chosenStop, stepsOn ? sql : null);
  const later = stopAfter !== null && spans && stopAfter < spans.length ? spans.slice(stopAfter) : null;
  const dimmed = later ? [{ from: later[0]!.from, to: later.at(-1)!.to }] : null;
  useEffect(() => {
    if (queryableId) {
      void dispatch(fetchSchema(queryableId));
    }
  }, [dispatch, queryableId, syncedAt]);

  // Results from another database are dropped, so they never appear under
  // this one's name. Saving a new chart keeps them, since its database is the same.
  const ranOn = useAppSelector((state) => state.query.ranOn);
  const otherDatabase = ranOn !== null && ranOn !== connectionId;
  useEffect(() => {
    if (otherDatabase) {
      abort.current?.();
      dispatch(runDiscarded());
    }
  }, [dispatch, otherDatabase]);
  // Leaving the page cancels a running query.
  useEffect(() => () => abort.current?.(), []);

  // Looks for conditions to filter once typing pauses.
  useEffect(() => {
    if (!sql.trim()) {
      return;
    }
    let request: { abort: () => void } | null = null;
    const timer = setTimeout(() => {
      request = dispatch(findFilters({ connectionId: queryableId, sql }));
    }, 400);
    return () => {
      clearTimeout(timer);
      request?.abort();
    };
  }, [dispatch, sql, queryableId, syncedAt]);

  // A saved chart keeps the periods chosen for its filters in its address, for links.
  const filterValues = useAppSelector((state) => state.query.filters.values);
  const savedId = saved?.id;
  useEffect(() => {
    if (savedId) {
      writeValuesToAddress(filterValues);
    }
  }, [filterValues, savedId]);

  /** Runs the SQL as it is now, with the filters' periods. */
  function start() {
    const state = store.getState();
    const current = state.query.sql;
    if (!current.trim() || !connectionId) {
      return;
    }
    // Stopping after a step runs the query as it's written, never a saved chart's run.
    const stop = stoppingAt(stopAfterRef.current, stepsOn ? current : null);
    const how = stop ? { ...filterRequest(state), stopAfterStep: stop } : runRequest(state);
    const request = dispatch(runQuery({ connectionId, sql: current, ...how }));
    abort.current = () => request.abort();
  }

  function run() {
    if (!store.getState().query.running) {
      start();
    }
  }

  // ⌘ or Ctrl + Enter runs from anywhere on the page, such as with the SQL hidden. The
  // SQL editor handles its own, and Mantine ignores keys typed into fields. Not in a dialog.
  useHotkeys([
    [
      'mod+Enter',
      () => {
        if (!document.activeElement?.closest('[role="dialog"]')) {
          run();
        }
      },
    ],
  ]);

  /** Runs again with new filter periods, in place of any run still going. */
  function rerun() {
    abort.current?.();
    start();
  }

  // A chart that has just opened runs once it has a database. Until a run
  // finishes, leaving cancels it and coming back starts it again, as StrictMode
  // does at once in development.
  const runOpened = useEffectEvent(() => {
    abort.current?.();
    start();
  });
  useEffect(() => {
    if (runOnOpen && connectionId) {
      runOpened();
      return () => abort.current?.();
    }
  }, [runOnOpen, connectionId]);

  /** Selects part of the query, opening it if it's hidden. */
  function showSelected(select: Selection) {
    setSelection(select);
    if (sqlHidden) {
      splitter.current?.toggleCollapse(0);
    }
  }

  // The SQL slides away, except while someone drags it or prefers less motion.
  const slide = resizing || reduceMotion ? undefined : 'flex-basis 250ms ease';
  // The left pane: the chart's own settings, the database and its schema, how the
  // results are drawn, its filters, or what its values say. All stay mounted, so switching keeps what's open in each.
  const leftPane = (
    <Tabs
      value={tab}
      onChange={(value) => {
        if (value) {
          setTab(value as LeftTab);
          // What the Filters tab pointed at goes with it.
          setHighlight(null);
        }
      }}
      h="100%"
      display="flex"
      style={{ flexDirection: 'column' }}
    >
      <Tabs.List>
        {/* Closer than usual, so that all five fit beside the SQL on a small laptop. */}
        {leftTabs.filter(({ value }) => title === undefined || value !== 'chart').map(({ value, label }) => (
          <Tabs.Tab key={value} value={value} px="xs">
            {label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <Tabs.Panel value="chart" pt="sm" flex={1} mih={0}>
        <ChartDescription />
      </Tabs.Panel>
      <Tabs.Panel value="connection" pt="sm" flex={1} mih={0}>
        {locked ? (
          <Text size="sm" c="dimmed">
            You can’t query this chart’s database, so it can’t change. Ask an admin for Can query on it.
          </Text>
        ) : (
          <ConnectionPanel connection={connection} connections={connections} onConnectionChange={onConnectionChange} />
        )}
      </Tabs.Panel>
      <Tabs.Panel value="visualization" pt="sm" flex={1} mih={0}>
        <Suspense fallback={<Loading label="Loading the chart editor" />}>
          <QueryChartEditor />
        </Suspense>
      </Tabs.Panel>
      <Tabs.Panel value="filters" pt="sm" flex={1} mih={0}>
        <FiltersTab onHighlight={setHighlight} onRun={rerun} />
      </Tabs.Panel>
      <Tabs.Panel value="analyze" pt="sm" flex={1} mih={0}>
        {/* Nothing is worked out until it's opened. */}
        {tab === 'analyze' && (
          <Suspense fallback={<Loading label="Loading the analysis" />}>
            <QueryAnalysis canKeep />
          </Suspense>
        )}
      </Tabs.Panel>
    </Tabs>
  );
  // The SQL's header, inside its frame. It stays when the SQL is hidden, so it can be shown again.
  const sqlStrip = (
    <Group
      justify="space-between"
      wrap="nowrap"
      h={36}
      pl={4}
      pr={6}
      style={{
        border: '1px solid var(--mantine-color-default-border)',
        borderRadius: sqlHidden ? 'var(--mantine-radius-sm)' : 'var(--mantine-radius-sm) var(--mantine-radius-sm) 0 0',
      }}
    >
      <Tooltip label={sqlHidden ? `Show the ${language.word}` : `Hide the ${language.word}`}>
        <ActionIcon
          variant="subtle"
          color="gray"
          aria-label={`${language.word} editor`}
          aria-expanded={!sqlHidden}
          aria-controls="sql"
          onClick={() => splitter.current?.toggleCollapse(0)}
        >
          <AccordionChevron
            size={16}
            style={{
              transform: sqlHidden ? undefined : 'rotate(180deg)',
              transition: slide && 'transform 250ms ease',
            }}
          />
        </ActionIcon>
      </Tooltip>
      {stepsOn && (
        <StepStrip
          query={sql}
          reading={steps}
          canEdit={!locked}
          zone={connection?.timeZone || 'UTC'}
          stopAfter={stopAfter}
          onQuery={(query, select) => {
            dispatch(sqlChanged(query));
            // A form's change leaves the query hidden. A stage to type into opens it.
            if (select.focus) {
              showSelected(select);
            } else {
              setSelection(select);
            }
          }}
          onSelect={showSelected}
          onStopAfter={(step) => {
            setStopAfter(step);
            rerun();
          }}
        />
      )}
      <Group gap="xs" wrap="nowrap">
        {running !== null && (
          <Button size="compact-sm" variant="default" onClick={() => abort.current?.()}>
            Cancel
          </Button>
        )}
        <Tooltip label={`${mac ? '⌘' : 'Ctrl'} + Enter also runs the query`}>
          <Button
            size="compact-sm"
            px="md"
            onClick={run}
            loading={running !== null}
            disabled={!sql.trim() || !connection}
          >
            Run
          </Button>
        </Tooltip>
      </Group>
    </Group>
  );
  const sqlAndResults = (
    <Stack
      gap={0}
      // A narrow page scrolls, so this can't take its height from the page.
      h={wide ? '100%' : '85dvh'}
    >
      {sqlStrip}
      <Splitter
        orientation="vertical"
        flex={1}
        mih={0}
        // Room on both sides of the handle, so the panes don't crowd it.
        lineSize={24}
        splitterRef={splitter}
        onCollapseChange={(_, collapsed) => setSqlHidden(collapsed)}
        onResizeStart={() => setResizing(true)}
        onResizeEnd={() => setResizing(false)}
        getHandleProps={() => ({ 'aria-label': `Resize the ${language.word}` })}
        styles={handleStyles}
      >
        {/* Hidden rather than removed, so the editor keeps its cursor and undo history. */}
        <Splitter.Pane
          id="sql"
          defaultSize={33.333}
          min={15}
          collapsible
          inert={sqlHidden}
          style={{ overflow: 'hidden', transition: slide }}
        >
          <SqlEditor
            value={sql}
            tables={tables ?? noTables}
            language={language}
            onChange={(value) => dispatch(sqlChanged(value))}
            onRun={run}
            highlighted={highlight}
            dimmed={dimmed}
            selection={selection}
            readOnly={locked}
          />
        </Splitter.Pane>
        <Splitter.Pane defaultSize={66.667} min={25} style={{ overflow: 'hidden', transition: slide }}>
          <Stack gap="sm" h="100%">
            <Group gap="sm" mih={36}>
              <SegmentedControl
                aria-label="View results as"
                data={[
                  { value: 'table', label: 'Table' },
                  { value: 'chart', label: 'Visualize' },
                ]}
                value={view}
                onChange={(value) => dispatch(viewChanged(value as ResultView))}
              />
              <Box ml="auto">
                <FilterBar onChange={rerun} />
              </Box>
            </Group>
            {UnderFilters && <UnderFilters onChange={rerun} />}
            <Box flex={1} mih={0} style={{ overflow: 'auto' }}>
              {/* Until the effect above drops them. */}
              {!otherDatabase && (
                <Results
                  analyzing={tab === 'analyze'}
                  canKeep
                  editable={locked || !connection ? undefined : { onRun: rerun }}
                />
              )}
            </Box>
            {!otherDatabase && <ContextHint />}
          </Stack>
        </Splitter.Pane>
      </Splitter>
    </Stack>
  );

  return (
    <LanguageContext.Provider value={language}>
      <Stack
        gap="sm"
        mih={480}
        h={{
          md: 'calc(100dvh - var(--app-shell-header-offset, 0rem) - 2 * var(--mantine-spacing-md))',
        }}
      >
        {!dashboardControls && <LeaveGuard />}
        {above}
        <Group gap="md" wrap="nowrap">
          <Group gap="xs" wrap="nowrap" flex={1} miw={0}>
            {/* A dashboard's or document's chart lives there; a saved chart, in its folder. A new chart is in neither yet. */}
            {editing ? (
              <BackLink
                to={`/${editing.owner.kind}s/${editing.owner.id}`}
                label={`Back to the ${editing.owner.kind}`}
              />
            ) : (
              saved && <BackToFolder folderId={saved.folderId} />
            )}
            {title ?? <ChartHeading />}
          </Group>
          <Group gap="xs" wrap="nowrap">
            {dashboardControls ?? (
              <>
                {saved && <BookmarkButton target={{ kind: 'chart', id: saved.id, name: saved.name }} />}
                {saved && <ShareButton item={{ kind: 'chart', id: saved.id, name: saved.name }} />}
                <Suspense fallback={<Button disabled>Save</Button>}>
                  <SaveControls connectionId={connectionId} />
                </Suspense>
              </>
            )}
          </Group>
        </Group>
        {locked ? (
          <Callout kind="info" py="xs">
            You can’t query this chart’s database, so its {language.word} is read-only. You can still change how it’s drawn, its name,
            and its description.
          </Callout>
        ) : (
          (saved || dashboardControls) &&
          !connection && (
            <Callout kind="error" py="xs">
              This chart’s database connection was deleted. Choose a database under Connection to run it.
            </Callout>
          )
        )}
        {wide ? (
          <Splitter
            flex={1}
            mih={0}
            lineSize={24}
            getHandleProps={() => ({ 'aria-label': 'Resize the chart editor' })}
            styles={handleStyles}
          >
            <Splitter.Pane defaultSize={33.333} min={20} max={60} style={{ overflow: 'hidden' }}>
              {leftPane}
            </Splitter.Pane>
            <Splitter.Pane defaultSize={66.667} min={40} style={{ overflow: 'hidden' }}>
              {sqlAndResults}
            </Splitter.Pane>
          </Splitter>
        ) : (
          // On narrow screens, the left pane goes below the rest.
          <Stack gap="md">
            {sqlAndResults}
            {leftPane}
          </Stack>
        )}
      </Stack>
    </LanguageContext.Provider>
  );
}

/**
 * A saved chart for someone who can only view it: its results and its
 * filters, and for Editors and Admins its SQL, read-only. Viewers never get the
 * SQL. It runs on the server as saved, so it needs no access to the database.
 */
function ChartViewer() {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const role = useRole();
  const { saved, view, runOnOpen } = useAppSelector((state) => state.query);
  const [analyzing, setAnalyzing] = useState(false);
  const abort = useRef<(() => void) | null>(null);
  const connectionId = saved?.connectionId ?? null;
  const sql = saved?.sql ?? '';

  function start() {
    const state = store.getState();
    if (!connectionId) {
      return;
    }
    const request = dispatch(runQuery({ connectionId, sql: state.query.sql, ...runRequest(state) }));
    abort.current = () => request.abort();
  }
  function rerun() {
    abort.current?.();
    start();
  }
  const runOpened = useEffectEvent(() => {
    abort.current?.();
    start();
  });
  useEffect(() => {
    if (runOnOpen && connectionId) {
      runOpened();
      return () => abort.current?.();
    }
  }, [runOnOpen, connectionId]);

  // Those who can see the SQL find its filters' conditions, so each shows what the SQL says.
  useEffect(() => {
    if (!sql.trim()) {
      return;
    }
    const request = dispatch(findFilters({ connectionId, sql }));
    return () => request.abort();
  }, [dispatch, sql, connectionId]);

  // The filters' values stay in the address, for links.
  const filterValues = useAppSelector((state) => state.query.filters.values);
  useEffect(() => {
    writeValuesToAddress(filterValues);
  }, [filterValues]);

  if (!saved) {
    return null;
  }
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <BackToFolder folderId={saved.folderId} />
        <div>
          <Group gap="xs" wrap="nowrap">
            <Title order={3}>{saved.name || 'Untitled chart'}</Title>
            <BookmarkButton target={{ kind: 'chart', id: saved.id, name: saved.name }} />
          </Group>
          {saved.description && (
            <Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
              {saved.description}
            </Text>
          )}
          <Text size="xs" c="dimmed" mt={4}>
            {role === 'viewer'
              ? 'You can view this chart and change its filters.'
              : saved.folderAccess === 'none'
                ? 'You can view this chart, but not change it: it was shared with you as Viewer.'
                : 'You can view this chart, but not change it: you have Viewer access to its folder.'}
          </Text>
        </div>
        <Box ml="auto">
          <ShareButton item={{ kind: 'chart', id: saved.id, name: saved.name }} />
        </Box>
      </Group>
      {!connectionId && (
        <Callout kind="error" py="xs">
          This chart’s database connection was deleted. Someone who can edit it needs to choose another.
        </Callout>
      )}
      {sql && (
        <ScrollArea.Autosize mah={200} type="auto">
          <Code block aria-label="SQL">
            {sql}
          </Code>
        </ScrollArea.Autosize>
      )}
      <Group gap="sm" mih={36}>
        <SegmentedControl
          aria-label="View results as"
          data={[
            { value: 'table', label: 'Table' },
            { value: 'chart', label: 'Chart' },
          ]}
          value={view}
          onChange={(value) => dispatch(viewChanged(value as ResultView))}
        />
        <Button
          variant={analyzing ? 'light' : 'default'}
          aria-expanded={analyzing}
          onClick={() => setAnalyzing((open) => !open)}
        >
          Analyze
        </Button>
        <Box ml="auto">
          <FilterBar onChange={rerun} />
        </Box>
      </Group>
      <Flex direction={{ base: 'column-reverse', md: 'row' }} gap="md" h={{ md: 'calc(100dvh - 300px)' }} mih={320}>
        {analyzing && (
          <Box component="aside" aria-label="Analyze" w={{ md: 340 }} flex="none">
            <Suspense fallback={<Loading label="Loading the analysis" />}>
              <QueryAnalysis canKeep={false} />
            </Suspense>
          </Box>
        )}
        <Box flex={1} miw={0} h={{ base: '60dvh', md: '100%' }} style={{ overflow: 'auto' }}>
          <Results analyzing={analyzing} canKeep={false} />
        </Box>
      </Flex>
    </Stack>
  );
}

/** Whether the keyboard has ⌘ rather than Ctrl, as on a Mac, an iPhone, or an iPad. */
const mac = /mac|iphone|ipad/i.test(
  (navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform,
);

/** The left pane's tabs. */
const leftTabs = [
  { value: 'chart', label: 'Chart' },
  { value: 'connection', label: 'Connection' },
  { value: 'visualization', label: 'Visualization' },
  { value: 'filters', label: 'Filters' },
  { value: 'analyze', label: 'Analyze' },
] as const;
type LeftTab = (typeof leftTabs)[number]['value'];

/** Handles show only their dots. */
const handleStyles = { thumb: { border: 'none', background: 'none' } };

interface ResultsProps {
  /** Whether Analyze is open, which draws what's chosen there. */
  analyzing: boolean;
  canKeep: boolean;
  editable?: EditableSql;
}

/** What the last run gave. With SQL that can change, its chart can offer to count in it. */
function Results({ analyzing, canKeep, editable }: ResultsProps) {
  const { running, outcome, view } = useAppSelector((state) => state.query);

  if (outcome?.kind === 'result') {
    return (
      <Box h="100%" opacity={running ? 0.4 : 1} aria-busy={running !== null}>
        {view === 'table' ? (
          <ResultsTable key={outcome.id} result={outcome.result} />
        ) : (
          <Card withBorder padding="md" h="100%">
            <Suspense fallback={<Loading label="Loading the chart" />}>
              <QueryChart analyzing={analyzing} canKeep={canKeep} editable={editable} />
            </Suspense>
          </Card>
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
    <Callout kind="error" title="The query didn't run">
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
    </Callout>
  );
}
