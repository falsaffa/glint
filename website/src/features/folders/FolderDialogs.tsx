import { Button, Group, List, Modal, ScrollArea, Stack, Text, TextInput } from '@mantine/core';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import type { Folder } from './foldersSlice';
import { FolderPicker, organizationTop } from './FolderPicker';
import { FolderTree } from './FolderTree';
import { describeChange, previewMove, principalKey, type AccessChange, type Moving } from './sharing';
import { pathTo, readOnly, withDescendants } from './tree';

/** Runs an action for a dialog, keeping it open with the error if it fails. */
function useAction(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

interface NameDialogProps {
  title: string;
  action: string;
  initial?: string;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}

/** Asks for a folder's name, to create or rename it. */
export function NameDialog({ title, action, initial = '', onSubmit, onClose }: NameDialogProps) {
  const [name, setName] = useState(initial);
  const { busy, error, run } = useAction(onClose);
  return (
    <Modal opened onClose={onClose} title={title}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => onSubmit(name));
        }}
      >
        <Stack>
          <TextInput
            label="Name"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            maxLength={100}
            data-autofocus
            required
          />
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!name.trim()}>
              {action}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

interface CreateFolderDialogProps {
  folders: Folder[];
  /** Where it goes unless changed: a folder's id, or the top of the organization's folders. */
  initialLocation: string;
  onSubmit: (parentId: string, name: string) => Promise<unknown>;
  onClose: () => void;
  /** For making something else, such as a dashboard, which goes in a folder. */
  title?: string;
  initialName?: string;
  action?: string;
  allowTop?: boolean;
}

/** Asks for a new folder's name and where it goes, or another new item's. */
export function CreateFolderDialog({
  folders,
  initialLocation,
  onSubmit,
  onClose,
  title = 'New folder',
  action = 'Create folder',
  allowTop = true,
  initialName = '',
}: CreateFolderDialogProps) {
  const [name, setName] = useState(initialName);
  const [location, setLocation] = useState(initialLocation);
  const { busy, error, run } = useAction(onClose);
  return (
    <Modal opened onClose={onClose} title={title}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(() => onSubmit(location, name));
        }}
      >
        <Stack>
          <TextInput
            label="Name"
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            maxLength={100}
            data-autofocus
            required
          />
          <FolderPicker
            label="Location"
            folders={folders}
            value={location}
            onChange={setLocation}
            allowTop={allowTop}
          />
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!name.trim()}>
              {action}
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** Where a folder can move to: the top of the organization's folders, or a folder. */
const topLevel = organizationTop;

/** Says who gains or loses access through a move. */
export function AccessChanges({ name, changes }: { name: string; changes: AccessChange[] }) {
  return (
    <Callout kind="warning" title={`Moving ${name} changes who has access`}>
      <List size="sm">
        {changes.map((change) => (
          <List.Item key={principalKey(change.principal)}>{describeChange(change)}</List.Item>
        ))}
      </List>
    </Callout>
  );
}

type Preview = { to: string; changes: AccessChange[] | null; error: string | null };

/** Asks the server who a move to `to` would give or take access from. */
function usePreview(moving: Moving, to: string | null) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const { folderId, from } = moving;
  const itemKind = moving.item?.kind;
  const itemId = moving.item?.id;
  useEffect(() => {
    if (to === null) {
      return;
    }
    let current = true;
    previewMove({ folderId, item: itemKind && itemId ? { kind: itemKind, id: itemId } : undefined, from }, to).then(
      (changes) => current && setPreview({ to, changes, error: null }),
      (failure: unknown) => current && setPreview({ to, changes: null, error: errorMessage(failure) }),
    );
    return () => {
      current = false;
    };
  }, [folderId, itemKind, itemId, from, to]);
  return preview?.to === to ? preview : null;
}

interface MoveDialogProps {
  folders: Folder[];
  /** What's moving. For a folder, it can't move into itself. A chart or dashboard keeps its own grants. */
  item: { name: string; folderId?: string; shared?: Moving['item']; parentId: string | null };
  /** Whether it can go at the top level. Only folders can, and only if the top-level setting allows it. */
  allowTop: boolean;
  onSubmit: (parentId: string) => Promise<unknown>;
  onClose: () => void;
}

/** Chooses where to move a folder or chart, and warns if that changes who has access to it. */
export function MoveDialog({ folders, item, allowTop, onSubmit, onClose }: MoveDialogProps) {
  const [target, setTarget] = useState<string | null>(null);
  const { busy, error, run } = useAction(onClose);
  const disabled = new Set([
    ...readOnly(folders),
    ...(item.folderId ? withDescendants(folders, item.folderId) : []),
  ]);
  const unchanged = target !== null && (target === topLevel ? item.parentId === null : target === item.parentId);
  const preview = usePreview(
    { folderId: item.folderId, item: item.shared, from: item.parentId ?? organizationTop },
    target === null || unchanged ? null : target,
  );

  return (
    <Modal opened onClose={onClose} title={`Move ${item.name}`}>
      <Stack>
        <ScrollArea.Autosize mah={360} type="auto">
          <FolderTree
            folders={folders}
            selected={target}
            onSelect={setTarget}
            reveal={item.parentId}
            disabled={disabled}
            topLevel={allowTop ? { selected: target === topLevel, onSelect: () => setTarget(topLevel) } : undefined}
          />
        </ScrollArea.Autosize>
        {preview?.changes && preview.changes.length > 0 && (
          <AccessChanges name={item.folderId ? `${item.name} and everything in it` : item.name} changes={preview.changes} />
        )}
        {preview?.error && <Callout kind="error">{preview.error}</Callout>}
        {error && <Callout kind="error">{error}</Callout>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy || (target !== null && !unchanged && preview === null)}
            disabled={target === null || unchanged || !!preview?.error}
            onClick={() => void run(() => onSubmit(target!))}
          >
            Move here
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface DeleteDialogProps {
  title: string;
  message: string;
  onSubmit: () => Promise<unknown>;
  onClose: () => void;
}

export function DeleteDialog({ title, message, onSubmit, onClose }: DeleteDialogProps) {
  const { busy, error, run } = useAction(onClose);
  return (
    <Modal opened onClose={onClose} title={title}>
      <Stack>
        <Text size="sm">{message}</Text>
        {error && <Callout kind="error">{error}</Callout>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" loading={busy} onClick={() => void run(onSubmit)}>
            Delete
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** How a folder is written in a sentence or a list, such as "Finance › Revenue". */
export function folderLabel(folders: Folder[], id: string): string {
  return pathTo(folders, id)
    .map((folder) => folder.name)
    .join(' › ');
}

interface ConfirmMoveDialogProps {
  name: string;
  /** Where it goes, as a sentence would say it. */
  to: string;
  /** Who gains or loses access. */
  changes: AccessChange[];
  /** For a folder, whose contents move with it. */
  withContents: boolean;
  onSubmit: () => Promise<unknown>;
  onClose: () => void;
}

/** Asks before a move that changes who has access to something. */
export function ConfirmMoveDialog({ name, to, changes, withContents, onSubmit, onClose }: ConfirmMoveDialogProps) {
  const { busy, error, run } = useAction(onClose);
  return (
    <Modal opened onClose={onClose} title={`Move ${name} to ${to}?`}>
      <Stack>
        <AccessChanges name={withContents ? `${name} and everything in it` : name} changes={changes} />
        {error && <Callout kind="error">{error}</Callout>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void run(onSubmit)} data-autofocus>
            Move
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
