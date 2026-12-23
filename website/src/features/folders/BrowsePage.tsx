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
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { chartClient, dashboardClient, folderClient } from '../../api/clients';
import { useAppDispatch, useAppStore } from '../../store';
import { useRole } from '../session/useRole';
import { hasChanges } from '../query/changes';
import { newChartStarted } from '../query/querySlice';
import { errorMessage } from '../../api/errors';
import { chartIconOf } from '../../components/chartIcons';
import { DashboardIcon, FolderIcon } from '../../components/icons';
import { BookmarkButton, useBookmark } from '../bookmarks/BookmarkButton';
import type { BookmarkTarget } from '../bookmarks/bookmarksSlice';
import { NewDashboardDialog } from '../dashboards/NewDashboardDialog';
import { DragMoveProvider, mergeDragProps, useDragSource, useDropTarget, type Dragged } from './dragMove';
import { ConfirmMoveDialog, CreateFolderDialog, DeleteDialog, MoveDialog, NameDialog } from './FolderDialogs';
import { locationLabel, organizationTop } from './FolderPicker';
import { atLeast, type Folder } from './foldersSlice';
import { FolderTree } from './FolderTree';
import { previewMove, type AccessChange } from './sharing';
import { ItemShareDialog } from './ItemShareDialog';
import { ShareDialog } from './ShareDialog';
import { childrenOf, myFolderOf, pathTo } from './tree';
import { itemKind, useCharts, type ChartRow } from './useCharts';
import { useFolders } from './useFolders';

type Dialog =
  | { kind: 'create' | 'create-dashboard'; location: string }
  | { kind: 'rename' | 'move' | 'delete' | 'share'; folder: Folder }
  | { kind: 'rename-chart' | 'move-chart' | 'delete-chart' | 'share-chart'; chart: ChartRow }
  | { kind: 'confirm-move'; item: Dragged; target: string; changes: AccessChange[] };

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** Where Browse opens: My Folder, or for a Viewer, who has none, the first folder they can see. */
const home = (folders: Folder[]) => myFolderOf(folders) ?? childrenOf(folders, null)[0];

/** My Folder, folders shared with the user, and the organization's folders, and what's in them. */
export function BrowsePage() {
  const { folderId } = useParams();
  const navigate = useNavigate();
  const { items, canCreateTopLevel, error, reload } = useFolders();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const current = items
    ? (items.find((folder) => folder.id === folderId) ?? (folderId ? undefined : home(items)))
    : undefined;
  // A folder shown only on the way to others shows nothing else.
  const charts = useCharts(current && atLeast(current.access, 'viewer') ? current.id : undefined);
  const dispatch = useAppDispatch();
  const store = useAppStore();

  if (items === null) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Loading folders" />;
  }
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
  // A dropped item moves at once, unless that changes who has access to it.
  const dropped = (item: Dragged, target: string) => {
    setMoveError(null);
    previewMove({ folderId: item.kind === 'folder' ? item.id : undefined, from: item.from }, target)
      .then((changes) =>
        changes.length > 0 ? setDialog({ kind: 'confirm-move', item, target, changes }) : move(item, target),
      )
      .catch((failure: unknown) => setMoveError(errorMessage(failure)));
  };

  return (
    <DragMoveProvider folders={items} canCreateTopLevel={canCreateTopLevel} onMove={dropped}>
      <Grid>
        <Grid.Col span={{ base: 12, md: 3 }}>
          <ScrollArea.Autosize mah="calc(100dvh - 120px)" type="auto">
            <BrowseTree
              folders={items}
              selected={current?.id ?? null}
              onCreateInOrganization={
                canCreateTopLevel ? () => setDialog({ kind: 'create', location: organizationTop }) : undefined
              }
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
          ) : folderId ? (
            <Alert color="yellow" title="This folder isn't here">
              It may have been deleted or moved somewhere you can&apos;t see. Choose another folder.
            </Alert>
          ) : (
            <Alert color="gray" title="Nothing here yet">
              No folders have been shared with you yet.
            </Alert>
          )}
        </Grid.Col>

        {dialog?.kind === 'create' && (
          <CreateFolderDialog
            folders={items}
            initialLocation={dialog.location}
            allowTop={canCreateTopLevel}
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
        {dialog?.kind === 'create-dashboard' && <NewDashboardDialog folderId={dialog.location} onClose={close} />}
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
            }}
            allowTop={canCreateTopLevel}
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
            item={{ name: dialog.chart.name, parentId: dialog.chart.folderId }}
            allowTop={false}
            onClose={close}
            onSubmit={(folderId) => move(draggedItem(dialog.chart), folderId)}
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
            changes={dialog.changes}
            withContents={dialog.item.kind === 'folder'}
            onClose={close}
            onSubmit={() => move(dialog.item, dialog.target)}
          />
        )}
        {dialog?.kind === 'share' && <ShareDialog folder={dialog.folder} onClose={close} />}
        {dialog?.kind === 'share-chart' && (
          <ItemShareDialog
            item={{ kind: dialog.chart.kind, id: dialog.chart.id, name: dialog.chart.name }}
            onClose={close}
          />
        )}
      </Grid>
    </DragMoveProvider>
  );
}

interface BrowseTreeProps {
  folders: Folder[];
  selected: string | null;
  onCreateInOrganization?: () => void;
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
        canMove(folder) ? mergeDragProps(source(draggedFolder(folder)), target(folder.id)) : target(folder.id)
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
});

const draggedItem = (row: ChartRow): Dragged => ({
  kind: row.kind,
  id: row.id,
  name: row.name,
  from: row.folderId,
});

const folderTarget = ({ id, name }: Folder): BookmarkTarget => ({ kind: 'folder', id, name });

const itemTarget = ({ kind, id, name, type }: ChartRow): BookmarkTarget => ({ kind, id, name, chartType: type });

/** Moving or renaming a folder needs Admin on it. My Folders stay where they are. */
const canMove = (folder: Folder) => atLeast(folder.access, 'admin') && !folder.myFolder && !folder.sharedMyFolder;

/** Deleting a folder needs Editor on the folder it's in, or Admin on it at the top level. */
function canDelete(folders: Folder[], folder: Folder) {
  if (folder.myFolder || folder.sharedMyFolder) {
    return false;
  }
  const parent = folders.find((f) => f.id === folder.parentId);
  return parent ? atLeast(parent.access, 'editor') : atLeast(folder.access, 'admin');
}

const describeAccess = (folder: Folder) =>
  folder.myFolder
    ? 'Only you can see this folder, unless you share it.'
    : {
        none: 'You see this folder only on the way to folders inside it that are shared with you.',
        viewer: 'You can view what’s in this folder.',
        editor: 'You can view and change what’s in this folder.',
        admin: 'You can change this folder, what’s in it, and who has access to it.',
      }[folder.access];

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
  const pathOnly = folder.access === 'none';
  const chartRows = pathOnly ? [] : sortCharts(charts.charts ?? [], sort);
  const source = useDragSource();
  const target = useDropTarget();
  const role = useRole();
  const canEdit = atLeast(folder.access, 'editor');
  // Viewers can't create anything anywhere, so New isn't for them. Others are told why it's off.
  const newButton = (label: string, onClick: () => void, variant?: string) =>
    role === 'viewer' || pathOnly ? null : (
      <Tooltip label="You can only view this folder." disabled={canEdit}>
        {/* A disabled button gets no hover, so this one only looks and acts disabled, to keep its tooltip. */}
        <Button
          variant={variant}
          data-disabled={!canEdit || undefined}
          aria-disabled={!canEdit || undefined}
          onClick={(event) => (canEdit ? onClick() : event.preventDefault())}
        >
          {label}
        </Button>
      </Tooltip>
    );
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
            {!pathOnly && <BookmarkButton target={folderTarget(folder)} />}
            <FolderMenu folder={folder} folders={folders} onAction={onAction} />
          </Group>
          <Text size="sm" c="dimmed">
            {describeAccess(folder)}
          </Text>
        </div>
        <Group gap="xs">
          {atLeast(folder.access, 'admin') && (
            <Button variant="default" onClick={() => onAction({ kind: 'share', folder })}>
              Share…
            </Button>
          )}
          {newButton('New dashboard', () => onAction({ kind: 'create-dashboard', location: folder.id }), 'default')}
          {newButton('New folder', () => onAction({ kind: 'create', location: folder.id }))}
        </Group>
      </Group>
      {charts.error && !pathOnly && <Alert color="red">{charts.error}</Alert>}
      {charts.charts === null && !charts.error && !pathOnly ? (
        <Loader size="sm" aria-label="Loading charts" />
      ) : inside.length === 0 && chartRows.length === 0 ? (
        <Card withBorder>
          <Text c="dimmed" size="sm">
            This folder is empty.
          </Text>
        </Card>
      ) : (
        <Table verticalSpacing="sm" withRowBorders={false}>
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
                to={`/browse/${child.id}`}
                icon={<FolderIcon />}
                name={
                  <Anchor component={Link} to={`/browse/${child.id}`}>
                    {child.name}
                  </Anchor>
                }
                kind="Folder"
                bookmark={child.access === 'none' ? undefined : folderTarget(child)}
                rowProps={
                  canMove(child) ? mergeDragProps(source(draggedFolder(child)), target(child.id)) : target(child.id)
                }
              >
                <FolderMenu folder={child} folders={folders} onAction={onAction} />
              </Row>
            ))}
            {chartRows.map((chart) => (
              <Row
                key={chart.id}
                to={`/${chart.kind === 'dashboard' ? 'dashboards' : 'charts'}/${chart.id}`}
                icon={(() => {
                  const Icon = chart.kind === 'dashboard' ? DashboardIcon : chartIconOf(chart.type);
                  return <Icon />;
                })()}
                rowProps={canEdit ? source(draggedItem(chart)) : undefined}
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
                bookmark={itemTarget(chart)}
                saved={[chart.updatedBy, chart.updatedAt && when.format(chart.updatedAt)].filter(Boolean).join(', ')}
              >
                <ItemMenu
                  target={itemTarget(chart)}
                  // Anyone who can open it can share it, up to their own access.
                  onShare={() => onAction({ kind: 'share-chart', chart })}
                  onRename={canEdit ? () => onAction({ kind: 'rename-chart', chart }) : undefined}
                  onMove={canEdit ? () => onAction({ kind: 'move-chart', chart }) : undefined}
                  onDelete={canEdit ? () => onAction({ kind: 'delete-chart', chart }) : undefined}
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
  /** Where the row goes: clicking anywhere on it opens this, as its name's link does. */
  to: string;
  icon: ReactNode;
  name: ReactNode;
  kind: string;
  saved?: string;
  /** What its bookmark icon is for, if it has one. */
  bookmark?: BookmarkTarget;
  /** For dragging the row, and dropping on it. */
  rowProps?: Record<string, unknown>;
  children: ReactNode;
}

/** Clicks on these do their own thing, not the row's. Menus count, though they're in a portal, since React passes their clicks up. */
const ownClicks = 'a, button, input, [role="menu"], [role="menuitem"], [role="dialog"]';

/**
 * A folder, chart, or dashboard. It lifts when the pointer or keyboard is on
 * it, and opens when clicked anywhere, so lifting keeps its promise.
 */
function Row({ to, icon, name, kind, saved, bookmark, rowProps, children }: RowProps) {
  const navigate = useNavigate();
  // The bookmark icon shows on the row being looked at, and on those bookmarked.
  const [active, setActive] = useState(false);
  const open = (event: MouseEvent<HTMLTableRowElement>) => {
    const target = event.target as HTMLElement;
    // Leave selecting text alone, and a click meant for something in the row.
    if (target.closest(ownClicks) || !window.getSelection()?.isCollapsed) {
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      window.open(to, '_blank', 'noopener');
      return;
    }
    void navigate(to);
  };
  return (
    <Table.Tr
      {...rowProps}
      className="glint-lift-row"
      onClick={open}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
    >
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
      <Table.Td w={1}>
        <Group gap={4} wrap="nowrap" justify="flex-end">
          {bookmark && <BookmarkButton target={bookmark} quiet={!active} />}
          {children}
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}

interface FolderMenuProps {
  folder: Folder;
  folders: Folder[];
  onAction: (dialog: Dialog) => void;
}

/** What the user may do to a folder, and nothing if they may do nothing. */
function FolderMenu({ folder, folders, onAction }: FolderMenuProps) {
  const admin = atLeast(folder.access, 'admin');
  const movable = canMove(folder);
  const deletable = canDelete(folders, folder);
  return (
    <ItemMenu
      target={folderTarget(folder)}
      canBookmark={folder.access !== 'none'}
      onShare={admin ? () => onAction({ kind: 'share', folder }) : undefined}
      onRename={movable ? () => onAction({ kind: 'rename', folder }) : undefined}
      onMove={movable ? () => onAction({ kind: 'move', folder }) : undefined}
      onDelete={deletable ? () => onAction({ kind: 'delete', folder }) : undefined}
    />
  );
}

interface ItemMenuProps {
  target: BookmarkTarget;
  canBookmark?: boolean;
  onShare?: () => void;
  onRename?: () => void;
  onMove?: () => void;
  onDelete?: () => void;
}

/** Bookmark, Share…, Rename, Move…, and Delete, for a folder or a chart: those the user may do. */
function ItemMenu({ target, canBookmark = true, onShare, onRename, onMove, onDelete }: ItemMenuProps) {
  const found = useBookmark(target);
  const bookmark = canBookmark ? found : null;
  if (!bookmark && !onShare && !onRename && !onMove && !onDelete) {
    return null;
  }
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${target.name}`}>
          ⋯
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {bookmark && <Menu.Item onClick={bookmark.toggle}>{bookmark.on ? 'Remove bookmark' : 'Bookmark'}</Menu.Item>}
        {onShare && <Menu.Item onClick={onShare}>Share…</Menu.Item>}
        {onRename && <Menu.Item onClick={onRename}>Rename</Menu.Item>}
        {onMove && <Menu.Item onClick={onMove}>Move…</Menu.Item>}
        {onDelete && (
          <Menu.Item color="red" onClick={onDelete}>
            Delete
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
