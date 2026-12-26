import {
  Button,
  Card,
  Group,
  Loader,
  Menu,
  Modal,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useHotkeys, useMediaQuery } from '@mantine/hooks';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';

import { dashboardClient } from '../../api/clients';
import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { BackToFolder } from '../../components/BackLink';
import { HeaderIconButton } from '../../components/HeaderIconButton';
import { CogIcon, PencilIcon, RefreshIcon } from '../../components/icons';
import { BookmarkButton } from '../bookmarks/BookmarkButton';
import { ShareButton } from '../folders/ShareButton';
import { valuesFromSearch, writeValuesToAddress } from '../filters/address';
import { filterNames, type Kind } from '../filters/value';
import { CreateFolderDialog } from '../folders/FolderDialogs';
import { atLeast } from '../folders/foldersSlice';
import { myFolderOf } from '../folders/tree';
import { AddItems, chartsFull, textsFull, type Addition } from './AddItems';
import { CopyChartDialog } from './CopyChartDialog';
import { useFolders } from '../folders/useFolders';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { useRecordOpened } from '../search/useRecordOpened';
import { useRole } from '../session/useRole';
import { DashboardBox } from './DashboardBox';
import { DashboardFilterBar } from './DashboardFilterBar';
import { DashboardGrid, type Handles } from './DashboardGrid';
import { DashboardLeaveGuard } from './DashboardLeaveGuard';
import { DashboardSettingsDialog } from './DashboardSettingsDialog';
import { ResultsAge } from './ResultsAge';
import {
  chartDuplicated,
  chartRemoved,
  chartRunsCancelled,
  currentValue,
  dashboardDescribed,
  dashboardFilterAdded,
  dashboardValuesLoaded,
  dashboardNamed,
  editCancelled,
  editStarted,
  hasDashboardChanges,
  itemPlaced,
  minTextHeight,
  openDashboard,
  runCharts,
  saveDashboard,
  textAdded,
  textDuplicated,
  textPadded,
  textRemoved,
  textWritten,
  toInput,
  type Dashboard,
  type DashboardChart,
  type DashboardFilter,
  type DashboardText,
} from './dashboardSlice';
import { stackBelow, type GridBox } from './layout';
import { TextSection } from './TextSection';

type Dialog = 'discard' | 'conflict' | 'copy' | 'pick' | 'settings' | null;

/** A dashboard: its charts and text on the grid, each chart run when it opens, and changed in edit mode. */
export function DashboardPage() {
  const { dashboardId = '' } = useParams();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const store = useAppStore();
  const state = useAppSelector((s) => s.dashboard);
  const changed = useAppSelector((s) => hasDashboardChanges(s.dashboard));
  const narrow = useMediaQuery(`(max-width: ${stackBelow - 1}px)`);
  useRecordOpened(SearchKind.DASHBOARD, state.saved?.id === dashboardId ? dashboardId : null);
  const running = useRef<{ abort: () => void } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Where a chart being chosen goes, if it's being added from the grid. */
  const [pickFor, setPickFor] = useState<GridBox | null>(null);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  /** The text being written now, if any is. */
  const [writing, setWriting] = useState<string | null>(null);
  // Runs of the charts linked to a filter whose value changed.
  const rerunning = useRef(new Set<{ abort: () => void }>());

  /** Runs every chart. The server may have kept their results, which refresh doesn't settle for. */
  const run = (refresh = false) => {
    const saved = store.getState().dashboard.saved;
    running.current?.abort();
    running.current = saved ? dispatch(runCharts({ dashboard: saved, refresh })) : null;
  };

  /** Runs again the charts linked to a filter whose value changed, and only those. */
  const rerunLinked = (filterId: string) => {
    const saved = store.getState().dashboard.saved;
    const filter = saved?.filters.find((f) => f.id === filterId);
    if (!saved || !filter) {
      return;
    }
    const request = dispatch(runCharts({ dashboard: saved, only: filter.links.map((l) => l.chartId) }));
    rerunning.current.add(request);
    void request.finally(() => rerunning.current.delete(request));
  };

  // Each visit, such as from Browse, has a new key, and runs the charts again.
  const openInEdit = (location.state as { edit?: boolean } | null)?.edit === true;
  useEffect(() => {
    // Back from the chart editor, the dashboard is still being edited, and its draft stays.
    const { draft, saved, runs } = store.getState().dashboard;
    if (saved && draft?.id === dashboardId) {
      // Charts still running when the editor opened were cancelled, so they run now. One changed since runs on its own.
      const only = saved.charts
        .filter(({ id, sql, connectionId }) =>
          draft.charts.some((c) => c.id === id && c.sql === sql && c.connectionId === connectionId && !runs[id]),
        )
        .map(({ id }) => id);
      const request = only.length > 0 ? dispatch(runCharts({ dashboard: saved, only })) : null;
      return () => {
        request?.abort();
        dispatch(chartRunsCancelled());
      };
    }
    // A link can choose the filters' values.
    dispatch(dashboardValuesLoaded(valuesFromSearch(window.location.search)));
    const opening = dispatch(openDashboard(dashboardId));
    void opening.then((action) => {
      if (openDashboard.fulfilled.match(action)) {
        // A new dashboard opens ready to edit.
        if (openInEdit && atLeast(action.payload.access, 'editor')) {
          dispatch(editStarted());
        }
        run();
      }
    });
    const reruns = rerunning.current;
    return () => {
      opening.abort();
      running.current?.abort();
      running.current = null;
      reruns.forEach((r) => r.abort());
      dispatch(chartRunsCancelled());
    };
    // `run` reads the store when it's called, so it needn't be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dashboardId, location.key, dispatch]);

  /** Saves the draft. With overwrite, over what someone else saved since it was opened. */
  const save = async (overwrite = false) => {
    const { draft } = store.getState().dashboard;
    if (!draft) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    const action = await dispatch(saveDashboard({ draft, overwrite }));
    setSaving(false);
    // Links may have changed, so charts with filter values run again.
    if (saveDashboard.fulfilled.match(action)) {
      const { values } = store.getState().dashboard;
      if (action.payload.filters.some((f) => currentValue(f, values))) {
        run();
      }
    }
    if (saveDashboard.rejected.match(action) && action.payload) {
      if (action.payload.conflict) {
        setDialog('conflict');
      } else {
        setSaveError(action.payload.message);
      }
    }
  };

  // E edits and S saves, as the buttons do. Mantine ignores keys typed into a field.
  useHotkeys([
    [
      'e',
      () => {
        const { id, saved, draft } = store.getState().dashboard;
        if (id === dashboardId && saved && !draft && !narrow && !dialog && atLeast(saved.access, 'editor')) {
          dispatch(editStarted());
        }
      },
    ],
    [
      's',
      () => {
        const { dashboard } = store.getState();
        if (dashboard.draft?.name.trim() && hasDashboardChanges(dashboard) && !saving && !dialog) {
          void save();
        }
      },
    ],
  ]);

  // The values chosen go in the address once the dashboard is open, so a link shows the same.
  const ready = state.id === dashboardId && state.saved?.id === dashboardId && !state.opening;
  const values = state.values;
  useEffect(() => {
    if (ready) {
      writeValuesToAddress(values);
    }
  }, [ready, values]);

  const addFilter = (kind: Kind) => setSettingsFor(dispatch(dashboardFilterAdded(kind)).payload.id);

  const saved = state.id === dashboardId ? state.saved : null;
  const shown = state.draft ?? saved;
  const charts = shown?.charts;
  const texts = shown?.texts;
  const items = useMemo(() => [...(charts ?? []).map(chartItem), ...(texts ?? []).map(textItem)], [charts, texts]);
  // The same function until something it uses changes, so that typing or dragging draws only what it changes.
  const editing = state.draft !== null;
  const filters = shown?.filters;
  const noMoreCharts = shown ? chartsFull(shown) : null;
  const noMoreTexts = shown ? textsFull(shown) : null;
  const draw = useCallback(
    (item: Item, handles: Handles | null) =>
      item.kind === 'text' ? (
        <TextItem
          text={item.text}
          handles={handles}
          editing={editing}
          writing={writing === item.id}
          onWriting={setWriting}
          duplicateBlocked={noMoreTexts}
        />
      ) : (
        <ChartItem
          chart={item.chart}
          handles={handles}
          editing={editing}
          dashboardId={dashboardId}
          filters={filters ?? []}
          duplicateBlocked={noMoreCharts}
        />
      ),
    [editing, writing, dashboardId, filters, noMoreCharts, noMoreTexts],
  );
  if (state.id === dashboardId && state.error) {
    return (
      <Callout kind="error" title="This dashboard can’t be opened">
        {state.error}
      </Callout>
    );
  }
  if (!saved) {
    return <Loader aria-label="Loading dashboard" />;
  }
  const draft = state.draft;
  const dashboard = draft ?? saved;
  // Why Edit is off, if it is.
  const editBlocked = !atLeast(saved.access, 'editor')
    ? 'You can only view this dashboard.'
    : narrow
      ? 'Widen the window to edit the dashboard.'
      : null;

  const cancel = () => {
    setSaveError(null);
    if (changed) {
      setDialog('discard');
    } else {
      dispatch(editCancelled());
    }
  };
  const close = () => setDialog(null);
  const add = (what: Addition, box: GridBox | null = null) => {
    if (what === 'new-chart') {
      void navigate(`/dashboards/${dashboardId}/charts/new`, { state: { box } });
    } else if (what === 'copy-chart') {
      setPickFor(box);
      setDialog('pick');
    } else {
      setWriting(dispatch(textAdded(box)).payload.id);
    }
  };

  return (
    <Stack>
      {/* As it's viewed, the buttons go below the name when there's no room beside it. */}
      <Group justify="space-between" align="flex-start" wrap={draft ? 'nowrap' : 'wrap'}>
        <Group gap="xs" align="flex-start" wrap="nowrap" flex={1} miw={draft ? 0 : 'min(100%, 320px)'}>
          <BackToFolder folderId={(draft ?? saved).folderId} />
          {draft ? (
            <Stack gap="xs" flex={1} maw={640}>
              <TextInput
                aria-label="Dashboard name"
                value={draft.name}
                onChange={(event) => dispatch(dashboardNamed(event.currentTarget.value))}
                maxLength={100}
                size="md"
                fw={700}
                error={!draft.name.trim() && 'Give the dashboard a name.'}
              />
              <Textarea
                aria-label="Description"
                placeholder="Description"
                value={draft.description}
                onChange={(event) => dispatch(dashboardDescribed(event.currentTarget.value))}
                maxLength={1000}
                autosize
                minRows={1}
                maxRows={4}
                size="sm"
              />
            </Stack>
          ) : (
            <div>
              <Group gap="xs" wrap="nowrap">
                <Title order={2}>{saved.name}</Title>
                <BookmarkButton target={{ kind: 'dashboard', id: saved.id, name: saved.name }} />
              </Group>
              {saved.description && (
                <Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
                  {saved.description}
                </Text>
              )}
            </div>
          )}
        </Group>
        {draft ? (
          <Group gap="xs" wrap="nowrap">
            {/* New text is ready to type in, so the focus doesn't come back here. */}
            <Menu position="bottom-end" returnFocus={writing === null}>
              <Menu.Target>
                <Button variant="light" rightSection={<span aria-hidden>▾</span>}>
                  Add
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <AddItems draft={draft} onAdd={(what) => add(what)} />
              </Menu.Dropdown>
            </Menu>
            <Menu position="bottom-end">
              <Menu.Target>
                <Button variant="light" rightSection={<span aria-hidden>▾</span>}>
                  Add filter
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                {(['date', 'text', 'number', 'boolean', 'grain'] as const).map((kind) => (
                  <Menu.Item key={kind} onClick={() => addFilter(kind)}>
                    {filterNames[kind]}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
            <Button variant="default" onClick={cancel} disabled={saving}>
              Cancel
            </Button>
            <Button
              onClick={() => void save()}
              loading={saving}
              disabled={!changed || !draft.name.trim()}
              title="Save (S)"
              aria-keyshortcuts="S"
            >
              Save
            </Button>
          </Group>
        ) : (
          <Group gap="xs">
            <ResultsAge dashboard={saved} />
            <Group gap={4} wrap="nowrap">
              <ShareButton icon item={{ kind: 'dashboard', id: saved.id, name: saved.name }} />
              <HeaderIconButton
                label="Refresh"
                icon={RefreshIcon}
                onClick={() => run(true)}
                disabled={saved.charts.length === 0}
              />
              {atLeast(saved.access, 'editor') && (
                <HeaderIconButton label="Settings" icon={CogIcon} onClick={() => setDialog('settings')} />
              )}
              <HeaderIconButton
                label="Edit"
                icon={PencilIcon}
                primary
                shortcut="E"
                disabledReason={editBlocked ?? undefined}
                onClick={() => dispatch(editStarted())}
              />
            </Group>
          </Group>
        )}
      </Group>
      {saveError && (
        <Callout kind="error" title="The dashboard wasn’t saved" withCloseButton onClose={() => setSaveError(null)}>
          {saveError}
        </Callout>
      )}
      <DashboardFilterBar
        dashboard={dashboard}
        editing={draft !== null}
        settingsFor={settingsFor}
        onSettingsFor={setSettingsFor}
        onValueChange={rerunLinked}
      />
      {items.length === 0 && draft && !narrow && (
        <Text c="dimmed" size="sm">
          This dashboard is empty. Click anywhere on the grid to add a chart or text.
        </Text>
      )}
      {items.length === 0 && (!draft || narrow) ? (
        <Card withBorder>
          <Text c="dimmed" size="sm">
            {draft ? 'This dashboard is empty. Add a chart or text with Add.' : 'This dashboard is empty.'}
          </Text>
        </Card>
      ) : (
        <DashboardGrid
          items={items}
          onPlace={draft ? (id, place) => dispatch(itemPlaced({ id, place })) : undefined}
          addMenu={draft ? (box) => <AddItems draft={draft} onAdd={(what) => add(what, box)} /> : undefined}
          fitsContent={(item) => item.kind === 'text'}
        >
          {draw}
        </DashboardGrid>
      )}

      <DashboardLeaveGuard dashboardId={dashboardId} />
      {dialog === 'discard' && (
        <Modal opened onClose={close} title="Discard changes?">
          <Stack>
            <Text size="sm">The dashboard goes back to how it was last saved.</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Keep editing
              </Button>
              <Button
                color="red"
                onClick={() => {
                  dispatch(editCancelled());
                  close();
                }}
              >
                Discard changes
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
      {dialog === 'conflict' && (
        <Modal opened onClose={close} title="Someone else saved this dashboard">
          <Stack>
            <Text size="sm">
              Someone else made changes to this dashboard since you opened it. Saving yours will overwrite their
              changes. Do you want to continue?
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button variant="default" onClick={() => setDialog('copy')}>
                Save as…
              </Button>
              <Button
                loading={saving}
                onClick={() => {
                  void save(true).then(close);
                }}
              >
                Save anyway
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
      {dialog === 'copy' && draft && <SaveAsDialog draft={draft} onClose={close} />}
      {dialog === 'settings' && <DashboardSettingsDialog dashboard={saved} onClose={close} />}
      {dialog === 'pick' && <CopyChartDialog box={pickFor} onClose={close} />}
    </Stack>
  );
}

type Item = ReturnType<typeof makeChartItem> | ReturnType<typeof makeTextItem>;

const makeChartItem = (chart: DashboardChart) => ({ kind: 'chart' as const, id: chart.id, place: chart.place, chart });
const makeTextItem = (text: DashboardText) => ({
  kind: 'text' as const,
  id: text.id,
  place: text.place,
  minHeight: minTextHeight,
  text,
});

/** Makes one thing from another only once, so an unchanged chart or text stays the same item on the grid. */
function once<From extends object, To>(make: (from: From) => To): (from: From) => To {
  const made = new WeakMap<From, To>();
  return (from) => {
    let to = made.get(from);
    if (to === undefined) {
      to = make(from);
      made.set(from, to);
    }
    return to;
  };
}
const chartItem = once(makeChartItem);
const textItem = once(makeTextItem);

interface ItemProps {
  handles: Handles | null;
  editing: boolean;
  duplicateBlocked: string | null;
}

/** A chart on the grid, with what its buttons do. */
function ChartItem({
  chart,
  handles,
  editing,
  dashboardId,
  filters,
  duplicateBlocked,
}: ItemProps & { chart: DashboardChart; dashboardId: string; filters: DashboardFilter[] }) {
  const { id } = chart;
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const run = useAppSelector((s) => s.dashboard.runs[id]);
  // Outside edit mode, its title opens it in the chart editor. The Viewer role never sees SQL, so has no editor.
  const role = useRole();
  const opens = !editing && role !== 'viewer';
  return (
    <DashboardBox
      chart={chart}
      run={run}
      to={opens ? `/dashboards/${dashboardId}/charts/${id}` : undefined}
      editing={
        editing
          ? {
              handles,
              onEdit: () => void navigate(`/dashboards/${dashboardId}/charts/${id}`),
              onDuplicate: () => dispatch(chartDuplicated(id)),
              duplicateBlocked,
              onRemove: () => dispatch(chartRemoved(id)),
              linkedTo: filters
                .filter((f) => f.links.some((l) => l.chartId === id))
                .map((f) => f.name.trim() || 'Untitled filter'),
            }
          : undefined
      }
    />
  );
}

/** Text on the grid, with what its buttons do. */
function TextItem({
  text,
  handles,
  editing,
  writing,
  onWriting,
  duplicateBlocked,
}: ItemProps & {
  text: DashboardText;
  writing: boolean;
  onWriting: Dispatch<SetStateAction<string | null>>;
}) {
  const { id } = text;
  const dispatch = useAppDispatch();
  return (
    <TextSection
      text={text}
      editing={
        editing
          ? {
              handles,
              writing,
              onWriting: (on) => onWriting((now) => (on ? id : now === id ? null : now)),
              onChange: (markdown) => dispatch(textWritten({ id, markdown })),
              onPadding: (padding) => dispatch(textPadded({ id, padding })),
              onDuplicate: () => dispatch(textDuplicated(id)),
              duplicateBlocked,
              onRemove: () => dispatch(textRemoved(id)),
            }
          : undefined
      }
    />
  );
}

/** Saves the draft as a new dashboard, beside the original unless another folder is chosen. */
function SaveAsDialog({ draft, onClose }: { draft: Dashboard; onClose: () => void }) {
  const { items } = useFolders();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  if (!items) {
    return null;
  }
  return (
    <CreateFolderDialog
      title="Save as a new dashboard"
      action="Save"
      allowTop={false}
      folders={items}
      // Shared on its own, its folder is hidden, so a copy goes to My Folder.
      initialLocation={draft.folderId || (myFolderOf(items)?.id ?? '')}
      initialName={`${draft.name} (copy)`.slice(0, 100)}
      onClose={onClose}
      onSubmit={async (folderId, name) => {
        const { cacheMinutes } = draft;
        const { dashboard } = await dashboardClient.createDashboard({
          folderId,
          input: { ...toInput(draft), name },
          ...(cacheMinutes !== null && { settings: { cacheMinutes } }),
        });
        if (dashboard) {
          // The changes are in the copy now, so leaving the original isn't losing them.
          dispatch(editCancelled());
          void navigate(`/dashboards/${dashboard.id}`);
        }
      }}
    />
  );
}
