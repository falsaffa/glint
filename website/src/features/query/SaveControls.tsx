import { Code as ErrorCode, ConnectError } from '@connectrpc/connect';
import {
  Button,
  CheckIcon,
  Group,
  Loader,
  Menu,
  Modal,
  Stack,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { chartClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { newMetricPath } from '../context/entries';
import { AddToDocumentDialog } from '../documents/AddToDocumentDialog';
import { chartFromEditor } from '../documents/fromEditor';
import { FolderPicker } from '../folders/FolderPicker';
import { folderForNew } from '../folders/tree';
import { useFolders } from '../folders/useFolders';
import { useRole } from '../session/useRole';
import { hasChanges } from './changes';
import { changesDiscarded, chartSaved } from './querySlice';
import { readyToSave, savedFrom } from './saving';

type Dialog = 'new' | 'copy' | 'discard' | 'conflict' | 'document' | { error: string } | null;

/** Says, at the top of the page, that the chart was saved. */
function notifySaved(name: string) {
  notifications.show({
    title: 'Chart saved',
    message: name,
    color: 'green',
    icon: <CheckIcon size={12} />,
  });
}

/** Save, Saved, or Save with Discard changes and Save as…, depending on the chart. */
export default function SaveControls({ connectionId }: { connectionId: string | null }) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const saved = useAppSelector((state) => state.query.saved);
  const changed = useAppSelector(hasChanges);
  const isAdmin = useRole() === 'admin';
  const blocked = useAppSelector((state) => {
    const ready = readyToSave(state, connectionId);
    return ready.ok ? null : ready.reason;
  });
  const nameless = useAppSelector((state) => !state.query.name.trim());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    const ready = readyToSave(store.getState(), connectionId);
    if (!ready.ok || !saved) {
      return;
    }
    setBusy(true);
    try {
      const { chart } = await chartClient.updateChart({
        id: saved.id,
        version: BigInt(saved.version),
        input: ready.input,
      });
      dispatch(chartSaved(savedFrom(chart!, ready.draft)));
      notifySaved(chart!.name);
    } catch (error) {
      setDialog(ConnectError.from(error).code === ErrorCode.Aborted ? 'conflict' : { error: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  }

  const reason = blocked ?? (saved && nameless ? 'Give the chart a name first.' : null);
  /** Add to a document…, which takes the chart as it is in the editor, saved or not. */
  const toDocument = (
    <Tooltip label={blocked} disabled={!blocked} position="left">
      <Menu.Item disabled={blocked !== null} onClick={() => setDialog('document')}>
        Add to a document…
      </Menu.Item>
    </Tooltip>
  );
  const more = (items: ReactNode, variant?: 'default') => (
    <Menu position="bottom-end">
      <Menu.Target>
        <Button px={8} variant={variant} aria-label="More ways to save" disabled={busy}>
          ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>{items}</Menu.Dropdown>
    </Menu>
  );
  let controls;
  if (!saved) {
    controls = (
      <Button.Group>
        <Tooltip label={reason} disabled={!reason}>
          {/* Disabled buttons don't show tooltips, so the wrapper does. */}
          <span>
            <Button disabled={reason !== null} onClick={() => setDialog('new')}>
              Save
            </Button>
          </span>
        </Tooltip>
        {more(toDocument)}
      </Button.Group>
    );
  } else if (!changed) {
    controls = (
      <Button.Group>
        <Button variant="default" disabled>
          Saved
        </Button>
        {more(
          <>
            {toDocument}
            {isAdmin && (
              <Menu.Item component={Link} to={newMetricPath(saved.id)}>
                Make this a metric
              </Menu.Item>
            )}
          </>,
          'default',
        )}
      </Button.Group>
    );
  } else {
    controls = (
      <Button.Group>
        <Tooltip label={reason} disabled={!reason}>
          {/* Looks disabled but still takes the pointer, so the tooltip says why. */}
          <Button
            loading={busy}
            data-disabled={reason !== null || undefined}
            aria-disabled={reason !== null}
            onClick={() => {
              if (reason === null) {
                void save();
              }
            }}
          >
            Save
          </Button>
        </Tooltip>
        {more(
          <>
            <Menu.Item onClick={() => setDialog('discard')}>Discard changes</Menu.Item>
            <Menu.Item disabled={blocked !== null} onClick={() => setDialog('copy')}>
              Save as…
            </Menu.Item>
            <Menu.Divider />
            {toDocument}
          </>,
        )}
      </Button.Group>
    );
  }

  const close = () => setDialog(null);
  return (
    <>
      {controls}
      {dialog === 'document' && <AddToDocumentDialog chart={() => chartFromEditor(store.getState())} onClose={close} />}
      {(dialog === 'new' || dialog === 'copy') && (
        <SaveDialog copy={dialog === 'copy'} connectionId={connectionId} onClose={close} />
      )}
      {dialog === 'discard' && (
        <Modal opened onClose={close} title="Discard changes?">
          <Stack>
            <Text size="sm">The chart goes back to how it was last saved.</Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button
                color="red"
                onClick={() => {
                  dispatch(changesDiscarded());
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
        <Modal opened onClose={close} title="Someone else saved this chart">
          <Stack>
            <Text size="sm">
              It was saved since you opened it, so saving now would replace their changes. Save yours as a new chart, so
              that nothing is lost.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              <Button onClick={() => setDialog('copy')}>Save as…</Button>
            </Group>
          </Stack>
        </Modal>
      )}
      {dialog !== null && typeof dialog === 'object' && (
        <Modal opened onClose={close} title="The chart wasn’t saved">
          <Stack>
            <Callout kind="error">{dialog.error}</Callout>
            <Group justify="flex-end">
              <Button onClick={close}>OK</Button>
            </Group>
          </Stack>
        </Modal>
      )}
    </>
  );
}

interface SaveDialogProps {
  /** Save as…, which makes a new chart and leaves the saved one as it was. */
  copy: boolean;
  title?: string;
  connectionId: string | null;
  onClose: () => void;
}

/** Asks for a name, a description, and a folder, then saves a new chart and opens it. */
export function SaveDialog({ copy, title, connectionId, onClose }: SaveDialogProps) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const navigate = useNavigate();
  const { items: folders, error: foldersError } = useFolders();
  const query = useAppSelector((state) => state.query);
  const [name, setName] = useState(() =>
    copy && query.saved ? `${query.name || query.saved.name} (copy)` : query.name,
  );
  const [description, setDescription] = useState(query.description);
  // Until chosen, Save as… keeps the original's folder, and a new chart goes in the one it was started from, or My Folder.
  const startedFrom = (useLocation().state as { folderId?: string } | null)?.folderId;
  const [chosen, setChosen] = useState<string | null>(null);
  const folderId = chosen ?? (folders ? folderForNew(folders, copy ? query.saved?.folderId : startedFrom) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const ready = readyToSave(store.getState(), connectionId);
    if (!ready.ok) {
      setError(ready.reason);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { chart } = await chartClient.createChart({ folderId, input: { ...ready.input, name, description } });
      dispatch(chartSaved(savedFrom(chart!, ready.draft)));
      notifySaved(chart!.name);
      onClose();
      void navigate(`/charts/${chart!.id}`, { state: { justSaved: true } });
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <Modal opened onClose={onClose} title={title ?? (copy ? 'Save as a new chart' : 'Save chart')}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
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
          <Textarea
            label="Description"
            description="Optional"
            value={description}
            onChange={(event) => setDescription(event.currentTarget.value)}
            maxLength={1000}
            autosize
            minRows={2}
            maxRows={6}
          />
          {folders ? (
            <FolderPicker label="Folder" folders={folders} value={folderId} onChange={setChosen} />
          ) : foldersError ? (
            <Callout kind="error">{foldersError}</Callout>
          ) : (
            <Loader size="sm" aria-label="Loading folders" />
          )}
          {error && <Callout kind="error">{error}</Callout>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={!name.trim() || !folderId}>
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
