import { Box, Button, Group, Loader, Modal, Stack, Text, Title, Tooltip } from '@mantine/core';
import { lazy, Suspense, useMemo, useState } from 'react';

import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import type { Connection } from '../connections/connectionsSlice';
import { DocumentBody, useNarrow } from '../documents/DocumentBody';
import {
  allChartsOf,
  documentChartChanged,
  documentWritten,
  hasDocumentChanges,
  waitingForImages,
  withoutPending,
  type Block,
  type Document,
  type ImageUploads,
} from '../documents/documentSlice';
import { PageContext, textWidth } from '../documents/FigureRow';
import { OwnDocument, useOwnRuns } from '../documents/ownDocument';
import { NotedChart, ValueNotes } from '../documents/ValueNotes';
import { CantAttach, hiddenReason, ownCharts } from './attachments';
import { EntryChartEditor } from './EntryChartEditor';

// Only writing needs it, and it's large.
const DocumentEditor = lazy(() => import('../documents/editor/DocumentEditor'));

interface Props {
  /** The entry's copy, as it is before these changes. */
  document: Document;
  imageUploads: ImageUploads;
  connections: Connection[];
  onUse: (document: Document) => void;
  onCancel: () => void;
}

/** An entry's copy of a document in the document editor, in the place of the entry's form, which keeps it until it's saved. */
export function AttachedDocumentEditor({ document, imageUploads, ...rest }: Props) {
  return (
    <OwnDocument document={document} imageUploads={imageUploads} editing>
      <Writing {...rest} />
    </OwnDocument>
  );
}

function Writing({ connections, onUse, onCancel }: Omit<Props, 'document' | 'imageUploads'>) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const draft = useAppSelector((s) => s.document.draft!);
  const waiting = useAppSelector((s) => waitingForImages(s.document));
  const narrow = useNarrow();
  const onNear = useOwnRuns();
  const page = useMemo(() => ({ narrow, onNear, hidden: hiddenReason }), [narrow, onNear]);
  /** The chart in the chart editor, which takes the document's place. */
  const [charting, setCharting] = useState<string | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const chart = charting === null ? undefined : allChartsOf(draft).find((c) => c.id === charting);
  if (chart) {
    return (
      <NotedChart value={{ chart, action: 'Use this chart' }}>
        <EntryChartEditor
          chart={
            chart.pending
              ? null
              : {
                  ...chart,
                  connectionId: chart.connectionId ?? '',
                  values: Object.fromEntries(chart.fixedValues.map((v) => [v.filterId, v.value])),
                }
          }
          startsOn={connections[0]?.id ?? ''}
          connections={connections}
          underFilters={ValueNotes}
          onCancel={() => setCharting(null)}
          onUse={({ values, ...fields }) => {
            const fixedValues = Object.entries(values).map(([filterId, value]) => ({ filterId, value }));
            dispatch(documentChartChanged({ chartId: chart.id, fields: { ...fields, canQuery: true }, fixedValues, result: null }));
            setCharting(null);
          }}
        />
      </NotedChart>
    );
  }

  const use = async () => {
    setBusy(true);
    setFailure(null);
    try {
      // A link to a chart can still come from another document, by pasting it.
      onUse({ ...draft, blocks: await ownCharts(withoutPending(draft.blocks)) });
    } catch (error) {
      setFailure(error instanceof CantAttach ? error.message : errorMessage(error));
      setBusy(false);
    }
  };
  const blocks = withoutPending(draft.blocks);
  const actions = (
    <>
      <Button
        variant="default"
        disabled={busy}
        onClick={() => (hasDocumentChanges(store.getState().document) ? setDiscarding(true) : onCancel())}
      >
        Cancel
      </Button>
      <Tooltip label={waiting} disabled={!waiting} withinPortal>
        {/* A disabled button gets no pointer events, so its wrapper shows why. */}
        <span>
          <Button loading={busy} disabled={!!waiting} onClick={() => void use()}>
            Use this document
          </Button>
        </span>
      </Tooltip>
    </>
  );
  return (
    <PageContext value={page}>
      <Stack align="center" gap="lg">
        <Box w="100%" maw={textWidth}>
          <Title order={2} style={{ overflowWrap: 'anywhere' }}>
            {draft.name.trim() || 'Untitled document'}
          </Title>
          <Text size="sm" c="dimmed">
            The entry’s own copy. Changing it changes no other document.
          </Text>
        </Box>
        {failure && (
          <Callout kind="error" w="100%" maw={textWidth}>
            {failure}
          </Callout>
        )}
        {/* Until the editor has loaded, the document shows as it reads, so nothing moves. */}
        <Suspense
          fallback={
            <>
              <Loader size="sm" aria-label="Opening the editor" />
              <DocumentBody blocks={blocks} narrow={narrow} onNear={onNear} />
            </>
          }
        >
          <DocumentEditor
            documentId=""
            blocks={blocks}
            onWritten={(written: Block[]) => dispatch(documentWritten(written))}
            actions={actions}
            onOpenChart={setCharting}
          />
        </Suspense>
        {discarding && (
          <Modal opened onClose={() => setDiscarding(false)} title="Discard changes?">
            <Stack>
              <Text size="sm">The document goes back to how it was before you opened it here.</Text>
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setDiscarding(false)}>
                  Keep editing
                </Button>
                <Button color="red" onClick={onCancel}>
                  Discard changes
                </Button>
              </Group>
            </Stack>
          </Modal>
        )}
      </Stack>
    </PageContext>
  );
}
