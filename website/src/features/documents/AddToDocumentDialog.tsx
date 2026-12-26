import { Anchor, Button, CheckIcon, Group, Modal, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';

import { CreateFolderDialog } from '../folders/FolderDialogs';
import { FolderItems } from '../folders/FolderItems';
import { myFolderOf } from '../folders/tree';
import { useFolders } from '../folders/useFolders';
import { addChartToDocument, newChart, newDocumentWithChart, type ChartFields, type Document, type FixedValue } from './documentSlice';
import { Callout } from '../../components/Callout';

/** Says that the chart went in, with the way to the document. Notifications are drawn outside the router, so it's a button. */
function notifyAdded(document: Document, navigate: NavigateFunction) {
  const id = `added-${document.id}`;
  notifications.show({
    id,
    title: 'Added to the document',
    message: (
      <Anchor
        component="button"
        type="button"
        size="sm"
        onClick={() => {
          notifications.hide(id);
          void navigate(`/documents/${document.id}`);
        }}
      >
        Open {document.name}
      </Anchor>
    ),
    color: 'green',
    icon: <CheckIcon size={12} />,
  });
}

/**
 * Adds the chart in the editor to a document the person can edit, or to a new
 * one, at the end, as the document's own copy, with the values its filters
 * have in the editor. The chart is taken as it is when a document is chosen.
 */
export function AddToDocumentDialog({
  chart,
  onClose,
}: {
  /** The chart as it is now in the editor, or null if it can't be added yet. */
  chart: () => { fields: ChartFields; fixedValues: FixedValue[] } | null;
  onClose: () => void;
}) {
  const { items } = useFolders();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);

  /** The chart as the document's own: an id of its own, so that it never shares one. */
  const copy = () => {
    const made = chart();
    if (!made) {
      throw new Error('The chart can’t be added yet. The editor says what it needs.');
    }
    return newChart(made.fields, made.fixedValues);
  };

  const add = async (documentId: string) => {
    setBusy(documentId);
    setFailure(null);
    try {
      notifyAdded(await addChartToDocument(documentId, copy()), navigate);
      onClose();
    } catch (error) {
      setFailure((error as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (naming && items) {
    return (
      <CreateFolderDialog
        title="Add to a new document"
        action="Create document"
        allowTop={false}
        folders={items}
        initialLocation={myFolderOf(items)?.id ?? ''}
        onClose={() => setNaming(false)}
        onSubmit={async (folderId, name) => {
          notifyAdded(await newDocumentWithChart(folderId, name, copy()), navigate);
          onClose();
        }}
      />
    );
  }
  return (
    <Modal opened onClose={onClose} title="Add to a document" size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          The chart goes at the end of the document, as the document’s own copy, with the values its filters have
          here. Changing this chart later won’t change the copy.
        </Text>
        {failure && <Callout kind="error">{failure}</Callout>}
        <FolderItems kind="document" action="Add" busy={busy} onChoose={(item) => void add(item.id)} />
        <Group justify="space-between">
          <Button variant="default" disabled={busy !== null || !items} onClick={() => setNaming(true)}>
            New document…
          </Button>
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
