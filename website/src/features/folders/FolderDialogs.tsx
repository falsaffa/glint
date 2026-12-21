import { Alert, Button, Group, Modal, ScrollArea, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';

import { errorMessage } from '../../api/errors';
import type { Folder } from './foldersSlice';
import { FolderPicker, organizationTop } from './FolderPicker';
import { FolderTree } from './FolderTree';
import { pathTo, withDescendants } from './tree';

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
          {error && <Alert color="red">{error}</Alert>}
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
          {error && <Alert color="red">{error}</Alert>}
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

interface MoveDialogProps {
  folders: Folder[];
  /** What's moving. For a folder, it can't move into itself. */
  item: { name: string; folderId?: string; parentId: string | null; private: boolean };
  /** Whether it can go at the top level. Only folders can. */
  allowTop: boolean;
  onSubmit: (parentId: string) => Promise<unknown>;
  onClose: () => void;
}

/** Chooses where to move a folder or chart, and warns if that changes who can see it. */
export function MoveDialog({ folders, item, allowTop, onSubmit, onClose }: MoveDialogProps) {
  const [target, setTarget] = useState<string | null>(null);
  const { busy, error, run } = useAction(onClose);
  const disabled = item.folderId ? withDescendants(folders, item.folderId) : new Set<string>();
  const destination =
    target === null ? null : target === topLevel ? null : folders.find((folder) => folder.id === target);
  const becomesPrivate = destination?.private ?? false;
  const unchanged = target !== null && (target === topLevel ? item.parentId === null : target === item.parentId);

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
        {target !== null && !unchanged && item.private && !becomesPrivate && (
          <Alert color="yellow">
            Everyone in your organization will be able to see {item.name}
            {item.folderId && ' and everything in it'}.
          </Alert>
        )}
        {target !== null && !unchanged && !item.private && becomesPrivate && (
          <Alert color="yellow">
            Only you will be able to see {item.name}
            {item.folderId && ' and everything in it'}.
          </Alert>
        )}
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={target === null || unchanged}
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
        {error && <Alert color="red">{error}</Alert>}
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
  /** Whether it becomes private, or else shared with everyone. */
  becomesPrivate: boolean;
  /** For a folder, whose contents move with it. */
  withContents: boolean;
  onSubmit: () => Promise<unknown>;
  onClose: () => void;
}

/** Asks before a move that changes who can see something. */
export function ConfirmMoveDialog({
  name,
  to,
  becomesPrivate,
  withContents,
  onSubmit,
  onClose,
}: ConfirmMoveDialogProps) {
  const { busy, error, run } = useAction(onClose);
  const what = withContents ? `${name} and everything in it` : name;
  return (
    <Modal opened onClose={onClose} title={`Move ${name} to ${to}?`}>
      <Stack>
        <Alert color="yellow">
          {becomesPrivate
            ? `Only you will be able to see ${what}.`
            : `Everyone in your organization will be able to see ${what}.`}
        </Alert>
        {error && <Alert color="red">{error}</Alert>}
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
