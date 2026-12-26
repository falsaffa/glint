import { Button, CheckIcon, Group, Menu, Modal, Stack, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { useAppDispatch, useAppStore } from '../../store';
import { atLeast } from '../folders/foldersSlice';
import { newChartStarted } from '../query/querySlice';
import { SaveDialog } from '../query/SaveControls';
import { AddToDocumentDialog } from './AddToDocumentDialog';
import { cantCopy, documentChartSaved, saveChartToDocument, type Document } from './documentSlice';
import { chartFromEditor } from './fromEditor';
import { Callout } from '../../components/Callout';

type Dialog = 'new' | 'gone' | 'document' | { error: string } | null;

interface Props {
  document: Document;
  chartId: string;
  connectionId: string | null;
  /** Why it can't be saved yet, if it can't, such as not having run since the SQL changed. */
  blocked: string | null;
  /** The user can't query its database, so can't make a new chart on it. */
  locked: boolean;
}

/**
 * Save as a new chart…, and for someone who can edit the document, Save to the
 * document, for one of its charts opened from the document as it reads.
 */
export function OpenedChartControls({ document, chartId, connectionId, blocked, locked }: Props) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = atLeast(document.access, 'editor');
  const newBlocked =
    blocked ??
    (locked
      ? 'You can’t query this chart’s database, so it can’t be a new chart. Ask an admin for Can query on it.'
      : null);

  async function saveToDocument() {
    const made = chartFromEditor(store.getState());
    if (blocked || !made) {
      return;
    }
    setBusy(true);
    let saved;
    try {
      saved = await saveChartToDocument(document.id, chartId, made);
    } catch (failure) {
      setBusy(false);
      setDialog({ error: (failure as Error).message });
      return;
    }
    if (!saved) {
      setBusy(false);
      setDialog('gone');
      return;
    }
    dispatch(documentChartSaved({ document: saved, chartId }));
    notifications.show({
      title: 'Saved to the document',
      message: made.fields.title,
      color: 'green',
      icon: <CheckIcon size={12} />,
    });
    // The editor is done with it, so leaving asks nothing.
    dispatch(newChartStarted());
    void navigate(`/documents/${document.id}`);
  }

  const close = () => setDialog(null);
  // Another document's copy of the chart needs its database to be queried.
  const documentBlocked = blocked ?? (locked ? cantCopy : null);
  const toDocument = (
    <Tooltip label={documentBlocked} disabled={!documentBlocked} position="left">
      <Menu.Item disabled={documentBlocked !== null} onClick={() => setDialog('document')}>
        Add to a document…
      </Menu.Item>
    </Tooltip>
  );
  const more = (items: ReactNode) => (
    <Menu position="bottom-end">
      <Menu.Target>
        <Button px={8} aria-label="More ways to save" disabled={busy}>
          ▾
        </Button>
      </Menu.Target>
      <Menu.Dropdown>{items}</Menu.Dropdown>
    </Menu>
  );
  const saveNewButton = (
    <Tooltip label={newBlocked} disabled={!newBlocked}>
      {/* Looks disabled but still takes the pointer, so the tooltip says why. */}
      <Button
        data-disabled={newBlocked !== null || undefined}
        aria-disabled={newBlocked !== null}
        onClick={() => newBlocked === null && setDialog('new')}
      >
        Save as a new chart…
      </Button>
    </Tooltip>
  );
  return (
    <>
      {canEdit ? (
        <Button.Group>
          <Tooltip label={blocked} disabled={!blocked}>
            <Button
              loading={busy}
              data-disabled={blocked !== null || undefined}
              aria-disabled={blocked !== null}
              onClick={() => void saveToDocument()}
            >
              Save to the document
            </Button>
          </Tooltip>
          {more(
            <>
              <Tooltip label={newBlocked} disabled={!newBlocked} position="left">
                <Menu.Item disabled={newBlocked !== null} onClick={() => setDialog('new')}>
                  Save as a new chart…
                </Menu.Item>
              </Tooltip>
              {toDocument}
            </>,
          )}
        </Button.Group>
      ) : (
        <Button.Group>
          {saveNewButton}
          {more(toDocument)}
        </Button.Group>
      )}
      {dialog === 'document' && <AddToDocumentDialog chart={() => chartFromEditor(store.getState())} onClose={close} />}
      {dialog === 'new' && (
        <SaveDialog copy={false} title="Save as a new chart" connectionId={connectionId} onClose={close} />
      )}
      {dialog === 'gone' && (
        <Modal opened onClose={close} title="This chart isn’t in the document any more">
          <Stack>
            <Text size="sm">
              Someone removed it from the document since you opened it, so it can’t be saved there. Save it as a new
              chart instead, so that nothing is lost.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Cancel
              </Button>
              {saveNewButton}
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
