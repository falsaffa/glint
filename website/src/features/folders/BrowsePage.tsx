import {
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
} from '@mantine/core';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { chartClient, folderClient } from '../../api/clients';
import { useAppDispatch, useAppStore } from '../../store';
import { hasChanges } from '../query/changes';
import { newChartStarted } from '../query/querySlice';
import { CreateFolderDialog, DeleteDialog, MoveDialog, NameDialog } from './FolderDialogs';
import { organizationTop } from './FolderPicker';
import type { Folder } from './foldersSlice';
import { FolderTree } from './FolderTree';
import { childrenOf, myFolderOf, pathTo } from './tree';
import { chartKind, useCharts, type ChartRow } from './useCharts';
import { useFolders } from './useFolders';

type Dialog =
  | { kind: 'create'; location: string }
  | { kind: 'rename' | 'move' | 'delete'; folder: Folder }
  | { kind: 'rename-chart' | 'move-chart' | 'delete-chart'; chart: ChartRow };

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** My Folder and the organization's folders, and what's in them. */
export function BrowsePage() {
  const { folderId } = useParams();
  const navigate = useNavigate();
  const { items, error, reload } = useFolders();
  const [dialog, setDialog] = useState<Dialog | null>(null);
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

  return (
    <Grid>
      <Grid.Col span={{ base: 12, md: 3 }}>
        <ScrollArea.Autosize mah="calc(100dvh - 120px)" type="auto">
          <FolderTree
            folders={items}
            selected={current?.id ?? null}
            linkTo={(id) => `/browse/${id}`}
            onCreateInOrganization={() => setDialog({ kind: 'create', location: organizationTop })}
          />
        </ScrollArea.Autosize>
      </Grid.Col>
      <Grid.Col span={{ base: 12, md: 9 }}>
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
          onSubmit={async (name) => {
            await chartClient.renameChart({ id: dialog.chart.id, name });
            forget(dialog.chart.id);
            await done();
          }}
        />
      )}
      {dialog?.kind === 'move-chart' && current && (
        <MoveDialog
          folders={items}
          item={{ name: dialog.chart.name, parentId: dialog.chart.folderId, private: current.private }}
          allowTop={false}
          onClose={close}
          onSubmit={async (folderId) => {
            await chartClient.moveChart({ id: dialog.chart.id, folderId });
            forget(dialog.chart.id);
            await done();
          }}
        />
      )}
      {dialog?.kind === 'delete-chart' && (
        <DeleteDialog
          title={`Delete ${dialog.chart.name}?`}
          message="Deleting a chart can’t be undone. Its database isn’t changed."
          onClose={close}
          onSubmit={async () => {
            await chartClient.deleteChart({ id: dialog.chart.id });
            forget(dialog.chart.id);
            await done();
          }}
        />
      )}
    </Grid>
  );
}

interface FolderViewProps {
  folder: Folder;
  folders: Folder[];
  charts: { charts: ChartRow[] | null; error: string | null };
  onAction: (dialog: Dialog) => void;
}

function FolderView({ folder, folders, charts, onAction }: FolderViewProps) {
  const path = pathTo(folders, folder.id);
  const inside = childrenOf(folders, folder.id);
  const chartRows = charts.charts ?? [];
  return (
    <Stack>
      {path.length > 1 && (
        <Breadcrumbs separator="›">
          {path.slice(0, -1).map((item) => (
            <Anchor key={item.id} component={Link} to={`/browse/${item.id}`} size="sm">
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
        <Button onClick={() => onAction({ kind: 'create', location: folder.id })}>New folder</Button>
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
              <Table.Th>Name</Table.Th>
              <Table.Th>Kind</Table.Th>
              <Table.Th>Last saved</Table.Th>
              <Table.Th aria-label="Actions" />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {inside.map((child) => (
              <Row
                key={child.id}
                name={
                  <Anchor component={Link} to={`/browse/${child.id}`}>
                    {child.name}
                  </Anchor>
                }
                kind="Folder"
              >
                <FolderMenu folder={child} onAction={onAction} />
              </Row>
            ))}
            {chartRows.map((chart) => (
              <Row
                key={chart.id}
                name={
                  <div>
                    <Anchor component={Link} to={`/charts/${chart.id}`}>
                      {chart.name}
                    </Anchor>
                    {chart.description && (
                      <Text size="xs" c="dimmed" lineClamp={2}>
                        {chart.description}
                      </Text>
                    )}
                  </div>
                }
                kind={chartKind(chart.type)}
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

interface RowProps {
  name: ReactNode;
  kind: string;
  saved?: string;
  children: ReactNode;
}

function Row({ name, kind, saved, children }: RowProps) {
  return (
    <Table.Tr>
      <Table.Td>{name}</Table.Td>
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
