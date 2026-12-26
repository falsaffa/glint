import { Anchor, Badge, Button, Group, Loader, Modal, Stack, Table, Text, Title } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';

import { contentClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { ListContentItemsResponse } from '../../gen/glint/v1/content_pb';
import { useAppDispatch } from '../../store';
import { accessFromProto, accessName, atLeast, fetchFolders, type Access } from '../folders/foldersSlice';
import { ShareDialog } from '../folders/ShareDialog';
import { ImagesSettings } from './ImagesSettings';

interface ContentFolder {
  id: string;
  name: string;
  parentId: string | null;
  myFolder: boolean;
  ownerName: string;
  access: Access;
  grantCount: number;
}

interface Row {
  folder: ContentFolder;
  depth: number;
}

/** The name an admin sees: a My Folder goes by its owner. */
const label = (f: ContentFolder) => (f.myFolder ? `${f.ownerName || 'Someone'}’s Folder` : f.name);

/** Orders folders as a tree: the organization's first, then each user's My Folder, each followed by what's inside. */
export function treeRows(folders: ContentFolder[]): { organization: Row[]; personal: Row[] } {
  const children = new Map<string | null, ContentFolder[]>();
  for (const f of folders) {
    const siblings = children.get(f.parentId) ?? [];
    siblings.push(f);
    children.set(f.parentId, siblings);
  }
  const walk = (folder: ContentFolder, depth: number, out: Row[]) => {
    out.push({ folder, depth });
    for (const child of children.get(folder.id) ?? []) {
      walk(child, depth + 1, out);
    }
  };
  const roots = [...(children.get(null) ?? [])].sort((a, b) => label(a).localeCompare(label(b)));
  const organization: Row[] = [];
  const personal: Row[] = [];
  for (const root of roots) {
    walk(root, 0, root.myFolder ? personal : organization);
  }
  return { organization, personal };
}

/** Settings › Content: every folder, for admins to see and to give access to. Read-only otherwise. */
export function ContentTab() {
  const dispatch = useAppDispatch();
  const [folders, setFolders] = useState<ContentFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<ContentFolder | null>(null);
  const [sharing, setSharing] = useState<ContentFolder | null>(null);

  const load = useCallback(() => {
    contentClient.listContentFolders({}).then(
      (res) =>
        setFolders(
          res.folders.map((f) => ({
            id: f.id,
            name: f.name,
            parentId: f.parentId || null,
            myFolder: f.myFolder,
            ownerName: f.ownerName,
            access: accessFromProto(f.access),
            grantCount: f.grantCount,
          })),
        ),
      (failure: unknown) => setError(errorMessage(failure)),
    );
  }, []);
  useEffect(load, [load]);

  if (folders === null) {
    return error ? <Callout kind="error">{error}</Callout> : <Loader size="sm" aria-label="Loading content" />;
  }
  const { organization, personal } = treeRows(folders);
  const table = (rows: Row[], name: string) => (
    <Table aria-label={name}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>Folder</Table.Th>
          <Table.Th>Your access</Table.Th>
          <Table.Th>Granted to</Table.Th>
          <Table.Th />
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map(({ folder, depth }) => (
          <Table.Tr key={folder.id}>
            <Table.Td style={{ paddingLeft: `calc(var(--mantine-spacing-sm) + ${depth * 20}px)` }}>
              {atLeast(folder.access, 'viewer') ? (
                <Anchor component={Link} to={`/browse/${folder.id}`} size="sm">
                  {label(folder)}
                </Anchor>
              ) : (
                <Text size="sm">{label(folder)}</Text>
              )}
            </Table.Td>
            <Table.Td>
              <Text size="sm" c={folder.access === 'none' ? 'dimmed' : undefined}>
                {accessName[folder.access]}
              </Text>
            </Table.Td>
            <Table.Td>
              {folder.grantCount === 0 ? (
                <Badge color="gray" variant="light">
                  {folder.myFolder ? 'Owner only' : depth === 0 ? 'Nobody' : 'Only from above'}
                </Badge>
              ) : (
                <Text size="sm">{folder.grantCount === 1 ? '1 user or group' : `${folder.grantCount} users and groups`}</Text>
              )}
            </Table.Td>
            <Table.Td>
              <Group gap="xs" justify="flex-end" wrap="nowrap">
                <Button size="xs" variant="default" onClick={() => setOpened(folder)} aria-label={`Open ${label(folder)}`}>
                  Open
                </Button>
                <Button size="xs" variant="default" onClick={() => setSharing(folder)} aria-label={`Access to ${label(folder)}`}>
                  Access…
                </Button>
              </Group>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );

  return (
    <Stack>
      <Callout kind="info" title="You’re viewing all content as an admin">
        This lists every folder, including ones nobody has access to. It’s read-only: to work on a folder, give yourself
        access with Access…, then open it in Browse.
      </Callout>
      {error && <Callout kind="error">{error}</Callout>}
      <Title order={4}>Organization folders</Title>
      {organization.length === 0 ? (
        <Text size="sm" c="dimmed">
          There are no organization folders yet.
        </Text>
      ) : (
        table(organization, 'Organization folders')
      )}
      <Title order={4}>My Folders</Title>
      {personal.length === 0 ? (
        <Text size="sm" c="dimmed">
          Nobody has a My Folder yet.
        </Text>
      ) : (
        table(personal, 'My Folders')
      )}
      <ImagesSettings />
      {opened && <ItemsDialog folder={opened} onClose={() => setOpened(null)} />}
      {sharing && (
        <ShareDialog
          asAdmin
          folder={{ id: sharing.id, name: label(sharing) }}
          onClose={() => {
            setSharing(null);
            load();
            void dispatch(fetchFolders());
          }}
        />
      )}
    </Stack>
  );
}

/** What's in a folder, read-only. */
function ItemsDialog({ folder, onClose }: { folder: ContentFolder; onClose: () => void }) {
  const [items, setItems] = useState<ListContentItemsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    contentClient.listContentItems({ folderId: folder.id }).then(setItems, (failure: unknown) => setError(errorMessage(failure)));
  }, [folder.id]);

  return (
    <Modal opened onClose={onClose} title={`Inside ${label(folder)}`} size="lg">
      {items === null ? (
        error ? (
          <Callout kind="error">{error}</Callout>
        ) : (
          <Loader size="sm" aria-label="Loading what’s inside" />
        )
      ) : items.charts.length + items.dashboards.length + items.documents.length === 0 ? (
        <Text size="sm" c="dimmed">
          No charts, dashboards, or documents are directly inside this folder.
        </Text>
      ) : (
        <Table aria-label={`Inside ${label(folder)}`}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Name</Table.Th>
              <Table.Th>Kind</Table.Th>
              <Table.Th>Last saved by</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {items.dashboards.map((d) => (
              <Table.Tr key={d.id}>
                <Table.Td>
                  <Text size="sm">{d.name}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">Dashboard</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{d.updatedBy || '—'}</Text>
                </Table.Td>
              </Table.Tr>
            ))}
            {items.documents.map((d) => (
              <Table.Tr key={d.id}>
                <Table.Td>
                  <Text size="sm">{d.name}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">Document</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{d.updatedBy || '—'}</Text>
                </Table.Td>
              </Table.Tr>
            ))}
            {items.charts.map((c) => (
              <Table.Tr key={c.id}>
                <Table.Td>
                  <Text size="sm">{c.name}</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">Chart</Text>
                </Table.Td>
                <Table.Td>
                  <Text size="sm">{c.updatedBy || '—'}</Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
      <Text size="xs" c="dimmed" mt="md">
        To open these, give yourself access to the folder, then find it in Browse.
      </Text>
    </Modal>
  );
}
