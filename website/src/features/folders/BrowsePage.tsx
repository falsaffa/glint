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

import { folderClient } from '../../api/clients';
import { CreateFolderDialog, DeleteDialog, MoveDialog, NameDialog } from './FolderDialogs';
import { organizationTop } from './FolderPicker';
import type { Folder } from './foldersSlice';
import { FolderTree } from './FolderTree';
import { childrenOf, myFolderOf, pathTo } from './tree';
import { useFolders } from './useFolders';

type Dialog = { kind: 'create'; location: string } | { kind: 'rename' | 'move' | 'delete'; folder: Folder };

/** My Folder and the organization's folders, and what's in them. */
export function BrowsePage() {
  const { folderId } = useParams();
  const navigate = useNavigate();
  const { items, error, reload } = useFolders();
  const [dialog, setDialog] = useState<Dialog | null>(null);

  if (items === null) {
    return error ? <Alert color="red">{error}</Alert> : <Loader aria-label="Loading folders" />;
  }
  const current = items.find((folder) => folder.id === folderId) ?? (folderId ? undefined : myFolderOf(items));
  const close = () => setDialog(null);
  const done = async () => {
    await reload();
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
          <FolderView folder={current} folders={items} onAction={setDialog} />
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
    </Grid>
  );
}

interface FolderViewProps {
  folder: Folder;
  folders: Folder[];
  onAction: (dialog: Dialog) => void;
}

function FolderView({ folder, folders, onAction }: FolderViewProps) {
  const path = pathTo(folders, folder.id);
  const inside = childrenOf(folders, folder.id);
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
      {inside.length === 0 ? (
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
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}

function Row({ name, kind, children }: { name: ReactNode; kind: string; children: ReactNode }) {
  return (
    <Table.Tr>
      <Table.Td>{name}</Table.Td>
      <Table.Td>
        <Text size="sm" c="dimmed">
          {kind}
        </Text>
      </Table.Td>
      <Table.Td w={1}>{children}</Table.Td>
    </Table.Tr>
  );
}

function FolderMenu({ folder, onAction }: { folder: Folder; onAction: (dialog: Dialog) => void }) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${folder.name}`}>
          ⋯
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => onAction({ kind: 'rename', folder })}>Rename</Menu.Item>
        <Menu.Item onClick={() => onAction({ kind: 'move', folder })}>Move…</Menu.Item>
        <Menu.Item color="red" onClick={() => onAction({ kind: 'delete', folder })}>
          Delete
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
