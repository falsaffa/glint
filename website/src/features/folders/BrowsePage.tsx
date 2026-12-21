import {
  AccordionChevron,
  ActionIcon,
  Alert,
  Anchor,
  Breadcrumbs,
  Button,
  Card,
  Grid,
  Group,
  Loader,
  Menu,
  ScrollArea,
  Stack,
  Table,
  Text,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { chartClient, dashboardClient, folderClient } from '../../api/clients';
import { useAppDispatch, useAppStore } from '../../store';
import { hasChanges } from '../query/changes';
import { newChartStarted } from '../query/querySlice';
import { errorMessage } from '../../api/errors';
import { BarLineChartIcon, ChartIcon, DashboardIcon, FolderIcon, PieChartIcon } from '../../components/icons';
import { DragMoveProvider, mergeDragProps, useDragSource, useDropTarget, type Dragged } from './dragMove';
import { ConfirmMoveDialog, CreateFolderDialog, DeleteDialog, MoveDialog, NameDialog } from './FolderDialogs';
import { locationLabel, organizationTop } from './FolderPicker';
import type { Folder } from './foldersSlice';
import { FolderTree } from './FolderTree';
import { childrenOf, myFolderOf, pathTo } from './tree';
import { itemKind, useCharts, type ChartRow } from './useCharts';
import { useFolders } from './useFolders';

type Dialog =
  | { kind: 'create' | 'create-dashboard'; location: string }
  | { kind: 'rename' | 'move' | 'delete'; folder: Folder }
  | { kind: 'rename-chart' | 'move-chart' | 'delete-chart'; chart: ChartRow }
  | { kind: 'confirm-move'; item: Dragged; target: string };

const chartIcons: Record<string, typeof ChartIcon> = { series: BarLineChartIcon, pie: PieChartIcon };

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** My Folder and the organization's folders, and what's in them. */
export function BrowsePage() {
  const { folderId } = useParams();
  const navigate = useNavigate();
  const { items, error, reload } = useFolders();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const charts = useCharts(folderId ?? (items ? myFolderOf(items)?.id : undefined));
  const dispatch = useAppDispatch();
  const store = useAppStore();

  if (items === null) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Loading folders" />;
  }
  const current = items.find((folder) => folder.id === folderId) ?? (folderId ? undefined : myFolderOf(items));
  const close = () => setDialog(null);
  const done = async () => {
    await Promise.all([reload(), charts.reload()]);
  };
  // A chart changed here that's also open, unchanged, on the Query page opens afresh next time.
  const forget = (chartId: string) => {
    const state = store.getState();
    if (state.query.saved?.id === chartId && !hasChanges(state)) {
      dispatch(newChartStarted());
    }
  };

  const move = async ({ kind, id }: Dragged, target: string) => {
    if (kind === 'folder') {
      await folderClient.moveFolder({ id, parentId: target });
    } else if (kind === 'dashboard') {
      await dashboardClient.moveDashboard({ id, folderId: target });
    } else {
      await chartClient.moveChart({ id, folderId: target });
      forget(id);
    }
    await done();
  };
  // Charts and dashboards share Rename, Move…, and Delete.
  const renameItem = async ({ kind, id }: ChartRow, name: string) => {
    if (kind === 'dashboard') {
      await dashboardClient.renameDashboard({ id, name });
    } else {
      await chartClient.renameChart({ id, name });
      forget(id);
    }
    await done();
  };
  const deleteItem = async ({ kind, id }: ChartRow) => {
    if (kind === 'dashboard') {
      await dashboardClient.deleteDashboard({ id });
    } else {
      await chartClient.deleteChart({ id });
      forget(id);
    }
    await done();
  };
  // A dropped item moves at once, unless that changes who can see it.
  const dropped = (item: Dragged, target: string) => {
    const becomesPrivate =
      target !== organizationTop && (items.find((folder) => folder.id === target)?.private ?? false);
    if (becomesPrivate !== item.private) {
      setDialog({ kind: 'confirm-move', item, target });
      return;
    }
    setMoveError(null);
    move(item, target).catch((failure: unknown) => setMoveError(errorMessage(failure)));
  };

  return (
    <DragMoveProvider folders={items} onMove={dropped}>
      <Grid>
        <Grid.Col span={{ base: 12, md: 3 }}>
          <ScrollArea.Autosize mah="calc(100dvh - 120px)" type="auto">
            <BrowseTree
              folders={items}
              selected={current?.id ?? null}
              onCreateInOrganization={() => setDialog({ kind: 'create', location: organizationTop })}
            />
          </ScrollArea.Autosize>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 9 }}>
          {moveError && (
            <Alert color="red" mb="md" withCloseButton onClose={() => setMoveError(null)} title="That didn’t move">
              {moveError}
            </Alert>
          )}
          {current ? (
            <FolderView folder={current} folders={items} charts={charts} onAction={setDialog} />
          ) : (
            <Alert color="yellow" title="This folder isn't here">
              It may have been deleted or moved somewhere you can&apos;t see. Choose another folder.
            </Alert>
          )}
        </Grid.Col>

        {dialog?.kind === 'create' && (
          <CreateFolderDialog
            folders={items}
            initialLocation={dialog.location}
            onClose={close}
            onSubmit={async (parentId, name) => {
              const { folder } = await folderClient.createFolder({ parentId, name });
              await done();
              if (folder) {
                void navigate(`/browse/${folder.id}`);
              }
            }}
          />
        )}
        {dialog?.kind === 'create-dashboard' && (
          <CreateFolderDialog
            title="New dashboard"
            action="Create dashboard"
            allowTop={false}
            folders={items}
            initialLocation={dialog.location}
            onClose={close}
            onSubmit={async (folderId, name) => {
              const { dashboard } = await dashboardClient.createDashboard({
                folderId,
                input: { name, description: '', charts: [] },
              });
              if (dashboard) {
                void navigate(`/dashboards/${dashboard.id}`, { state: { edit: true } });
              }
            }}
          />
        )}
        {dialog?.kind === 'rename' && (
          <NameDialog
            title={`Rename ${dialog.folder.name}`}
            action="Rename"
            initial={dialog.folder.name}
            onClose={close}
            onSubmit={async (name) => {
              await folderClient.renameFolder({ id: dialog.folder.id, name });
              await done();
            }}
          />
        )}
        {dialog?.kind === 'move' && (
          <MoveDialog
            folders={items}
            item={{
              name: dialog.folder.name,
              folderId: dialog.folder.id,
              parentId: dialog.folder.parentId,
              private: dialog.folder.private,
            }}
            allowTop
            onClose={close}
            onSubmit={async (parentId) => {
              await folderClient.moveFolder({ id: dialog.folder.id, parentId });
              await done();
            }}
          />
        )}
        {dialog?.kind === 'delete' && (
          <DeleteDialog
            title={`Delete ${dialog.folder.name}?`}
            message="Only empty folders can be deleted."
            onClose={close}
            onSubmit={async () => {
              await folderClient.deleteFolder({ id: dialog.folder.id });
              await done();
              if (dialog.folder.id === current?.id) {
                void navigate(dialog.folder.parentId ? `/browse/${dialog.folder.parentId}` : '/browse');
              }
            }}
          />
        )}
        {dialog?.kind === 'rename-chart' && (
          <NameDialog
            title={`Rename ${dialog.chart.name}`}
            action="Rename"
            initial={dialog.chart.name}
            onClose={close}
            onSubmit={(name) => renameItem(dialog.chart, name)}
          />
        )}
        {dialog?.kind === 'move-chart' && current && (
          <MoveDialog
            folders={items}
            item={{ name: dialog.chart.name, parentId: dialog.chart.folderId, private: current.private }}
            allowTop={false}
            onClose={close}
            onSubmit={(folderId) => move(draggedItem(dialog.chart, current.private), folderId)}
          />
        )}
        {dialog?.kind === 'delete-chart' && (
          <DeleteDialog
            title={`Delete ${dialog.chart.name}?`}
            message={
              dialog.chart.kind === 'dashboard'
                ? dialog.chart.chartCount === 0
                  ? 'Deleting a dashboard can’t be undone.'
                  : `Deleting a dashboard deletes its ${dialog.chart.chartCount === 1 ? 'chart' : `${dialog.chart.chartCount} charts`} too, and can’t be undone. Saved charts copied into it aren’t changed.`
                : 'Deleting a chart can’t be undone. Its database isn’t changed.'
            }
            onClose={close}
            onSubmit={() => deleteItem(dialog.chart)}
          />
        )}
        {dialog?.kind === 'confirm-move' && (
          <ConfirmMoveDialog
            name={dialog.item.name}
            to={locationLabel(items, dialog.target)}
            becomesPrivate={!dialog.item.private}
            withContents={dialog.item.kind === 'folder'}
            onClose={close}
            onSubmit={() => move(dialog.item, dialog.target)}
          />
        )}
      </Grid>
    </DragMoveProvider>
  );
}

interface BrowseTreeProps {
  folders: Folder[];
  selected: string | null;
  onCreateInOrganization: () => void;
}

/** The folder tree, whose folders can be dragged, and dropped on. */
function BrowseTree({ folders, selected, onCreateInOrganization }: BrowseTreeProps) {
  const source = useDragSource();
  const target = useDropTarget();
  return (
    <FolderTree
      folders={folders}
      selected={selected}
      linkTo={(id) => `/browse/${id}`}
      onCreateInOrganization={onCreateInOrganization}
      itemProps={(folder) =>
        folder.myFolder ? target(folder.id) : mergeDragProps(source(draggedFolder(folder)), target(folder.id))
      }
      organizationProps={target(organizationTop)}
    />
  );
}

const draggedFolder = (folder: Folder): Dragged => ({
  kind: 'folder',
  id: folder.id,
  name: folder.name,
  from: folder.parentId ?? organizationTop,
  private: folder.private,
});

const draggedItem = (row: ChartRow, inPrivate: boolean): Dragged => ({
  kind: row.kind,
  id: row.id,
  name: row.name,
  from: row.folderId,
  private: inPrivate,
});

interface FolderViewProps {
  folder: Folder;
  folders: Folder[];
  charts: { charts: ChartRow[] | null; error: string | null };
  onAction: (dialog: Dialog) => void;
}

function FolderView({ folder, folders, charts, onAction }: FolderViewProps) {
  const path = pathTo(folders, folder.id);
  const [sort, setSort] = useState<Sort>({ by: 'name', descending: false });
  const inside = sortFolders(childrenOf(folders, folder.id), sort);
  const chartRows = sortCharts(charts.charts ?? [], sort);
  const source = useDragSource();
  const target = useDropTarget();
  return (
    <Stack>
      {path.length > 1 && (
        <Breadcrumbs separator="›">
          {path.slice(0, -1).map((item) => (
            <Anchor key={item.id} component={Link} to={`/browse/${item.id}`} size="sm" px={4} {...target(item.id)}>
              {item.name}
            </Anchor>
          ))}
        </Breadcrumbs>
      )}
      <Group justify="space-between">
        <div>
          <Group gap="xs">
            <Title order={2}>{folder.name}</Title>
            {!folder.myFolder && <FolderMenu folder={folder} onAction={onAction} />}
          </Group>
          <Text size="sm" c="dimmed">
            {folder.private ? 'Only you can see this folder.' : 'Everyone in your organization can see this folder.'}
          </Text>
        </div>
        <Group gap="xs">
          <Button variant="default" onClick={() => onAction({ kind: 'create-dashboard', location: folder.id })}>
            New dashboard
          </Button>
          <Button onClick={() => onAction({ kind: 'create', location: folder.id })}>New folder</Button>
        </Group>
      </Group>
      {charts.error && <Alert color="red">{charts.error}</Alert>}
      {charts.charts === null && !charts.error ? (
        <Loader size="sm" aria-label="Loading charts" />
      ) : inside.length === 0 && chartRows.length === 0 ? (
        <Card withBorder>
          <Text c="dimmed" size="sm">
            This folder is empty.
          </Text>
        </Card>
      ) : (
        <Table verticalSpacing="sm" highlightOnHover>
          <Table.Thead>
            <Table.Tr>
              <SortHeader by="name" sort={sort} onSort={setSort}>
                Name
              </SortHeader>
              <SortHeader by="kind" sort={sort} onSort={setSort}>
                Kind
              </SortHeader>
              <SortHeader by="saved" sort={sort} onSort={setSort}>
                Last saved
              </SortHeader>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {inside.map((child) => (
              <Row
                key={child.id}
                icon={<FolderIcon />}
                name={
                  <Anchor component={Link} to={`/browse/${child.id}`}>
                    {child.name}
                  </Anchor>
                }
                kind="Folder"
                rowProps={mergeDragProps(source(draggedFolder(child)), target(child.id))}
              >
                <FolderMenu folder={child} onAction={onAction} />
              </Row>
            ))}
            {chartRows.map((chart) => (
              <Row
                key={chart.id}
                icon={(() => {
                  const Icon = chart.kind === 'dashboard' ? DashboardIcon : (chartIcons[chart.type] ?? ChartIcon);
                  return <Icon />;
                })()}
                rowProps={source(draggedItem(chart, folder.private))}
                name={
                  <div>
                    <Anchor
                      component={Link}
                      to={`/${chart.kind === 'dashboard' ? 'dashboards' : 'charts'}/${chart.id}`}
                    >
                      {chart.name}
                    </Anchor>
                    {chart.description && (
                      <Text size="xs" c="dimmed" lineClamp={2}>
                        {chart.description}
                      </Text>
                    )}
                  </div>
                }
                kind={itemKind(chart)}
                saved={[chart.updatedBy, chart.updatedAt && when.format(chart.updatedAt)].filter(Boolean).join(', ')}
              >
                <ItemMenu
                  name={chart.name}
                  onRename={() => onAction({ kind: 'rename-chart', chart })}
                  onMove={() => onAction({ kind: 'move-chart', chart })}
                  onDelete={() => onAction({ kind: 'delete-chart', chart })}
                />
              </Row>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}

type SortBy = 'name' | 'kind' | 'saved';
interface Sort {
  by: SortBy;
  descending: boolean;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

/** Folders stay above charts, whatever the order. Only sorting by name reverses them. */
function sortFolders(list: Folder[], { by, descending }: Sort): Folder[] {
  return by === 'name' && descending ? [...list].reverse() : list;
}

function sortCharts(list: ChartRow[], { by, descending }: Sort): ChartRow[] {
  const compare = {
    name: byName,
    kind: (a: ChartRow, b: ChartRow) => itemKind(a).localeCompare(itemKind(b)) || byName(a, b),
    saved: (a: ChartRow, b: ChartRow) => (a.updatedAt?.getTime() ?? 0) - (b.updatedAt?.getTime() ?? 0) || byName(a, b),
  }[by];
  return [...list].sort((a, b) => (descending ? compare(b, a) : compare(a, b)));
}

interface SortHeaderProps {
  by: SortBy;
  sort: Sort;
  onSort: (sort: Sort) => void;
  children: ReactNode;
}

/** A column heading that sorts by its column, and reverses the order when clicked again. */
function SortHeader({ by, sort, onSort, children }: SortHeaderProps) {
  const active = sort.by === by;
  return (
    <Table.Th aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : undefined}>
      <UnstyledButton
        fw={700}
        fz="sm"
        onClick={() =>
          // Newest first is the likelier wish for dates.
          onSort(active ? { by, descending: !sort.descending } : { by, descending: by === 'saved' })
        }
      >
        <Group gap={4} wrap="nowrap">
          {children}
          <AccordionChevron
            size={12}
            aria-hidden
            style={{
              opacity: active ? 1 : 0.3,
              transform: active && !sort.descending ? 'rotate(180deg)' : undefined,
            }}
          />
        </Group>
      </UnstyledButton>
    </Table.Th>
  );
}

interface RowProps {
  icon: ReactNode;
  name: ReactNode;
  kind: string;
  saved?: string;
  /** For dragging the row, and dropping on it. */
  rowProps?: Record<string, unknown>;
  children: ReactNode;
}

function Row({ icon, name, kind, saved, rowProps, children }: RowProps) {
  return (
    <Table.Tr {...rowProps}>
      <Table.Td>
        <Group gap="sm" wrap="nowrap" align="flex-start">
          <Text component="span" c="dimmed" mt={3} style={{ display: 'flex' }}>
            {icon}
          </Text>
          {name}
        </Group>
      </Table.Td>
      <Table.Td>
        <Text size="sm" c="dimmed">
          {kind}
        </Text>
      </Table.Td>
      <Table.Td>
        <Text size="sm" c="dimmed">
          {saved}
        </Text>
      </Table.Td>
      <Table.Td w={1}>{children}</Table.Td>
    </Table.Tr>
  );
}

function FolderMenu({ folder, onAction }: { folder: Folder; onAction: (dialog: Dialog) => void }) {
  return (
    <ItemMenu
      name={folder.name}
      onRename={() => onAction({ kind: 'rename', folder })}
      onMove={() => onAction({ kind: 'move', folder })}
      onDelete={() => onAction({ kind: 'delete', folder })}
    />
  );
}

interface ItemMenuProps {
  name: string;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}

/** Rename, Move…, and Delete, for a folder or a chart. */
function ItemMenu({ name, onRename, onMove, onDelete }: ItemMenuProps) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${name}`}>
          ⋯
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={onRename}>Rename</Menu.Item>
        <Menu.Item onClick={onMove}>Move…</Menu.Item>
        <Menu.Item color="red" onClick={onDelete}>
          Delete
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
