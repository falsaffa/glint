import { Box, Button, Card, Group, Loader, Modal, Stack, Text, Textarea, Title, Tooltip } from '@mantine/core';
import { useHotkeys, useMediaQuery } from '@mantine/hooks';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';

import { documentClient } from '../../api/clients';
import { BackToFolder } from '../../components/BackLink';
import { HeaderIconButton } from '../../components/HeaderIconButton';
import { CogIcon, DuplicateIcon, PencilIcon } from '../../components/icons';
import { LeaveGuard } from '../../components/LeaveGuard';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { BookmarkButton } from '../bookmarks/BookmarkButton';
import { CreateFolderDialog } from '../folders/FolderDialogs';
import { atLeast } from '../folders/foldersSlice';
import { ShareButton } from '../folders/ShareButton';
import { myFolderOf } from '../folders/tree';
import { useFolders } from '../folders/useFolders';
import { useRecordOpened } from '../search/useRecordOpened';
import { useRole } from '../session/useRole';
import {
  chartQueued,
  chartRunsCancelled,
  chartsOf,
  documentDescribed,
  documentNamed,
  documentWritten,
  editCancelled,
  editStarted,
  hasDocumentChanges,
  uploadsIn,
  isLinkedChart,
  isSavedAsIs,
  openDocument,
  runDocumentChart,
  runLinkedChart,
  runningAtOnce,
  runUnsavedChart,
  saveDocument,
  toInput,
  withoutPending,
  type Block,
  type Document,
} from './documentSlice';
import { DocumentTable } from './DocumentTable';
import { FigureRow, PageContext, rowWidth, textWidth } from './FigureRow';
import { LinkCard } from './LinkCard';
import { RunQueue } from './runQueue';
import { SettingsPanel } from './SettingsPanel';
import { Callout } from '../../components/Callout';

// Only documents with text need it.
const Markdown = lazy(() => import('../../components/Markdown'));
// Only writing needs it, and it's large.
const DocumentEditor = lazy(() => import('./editor/DocumentEditor'));

/** Below this, rows stack: each figure takes the full width. */
const stackBelow = 768;

/** The room between the back arrow and the title, when the arrow hangs in the margin. */
const backRoom = 8;

const changedFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

type Dialog = 'discard' | 'conflict' | 'copy' | 'settings' | null;

/** The title as it reads, as Title of order 2, so that it stays put when written in place. */
const titleType = {
  padding: 0,
  border: 0,
  minHeight: 0,
  fontFamily: 'var(--mantine-font-family-headings)',
  fontSize: 'var(--mantine-h2-font-size)',
  lineHeight: 'var(--mantine-h2-line-height)',
  fontWeight: 'var(--mantine-h2-font-weight)',
  letterSpacing: '-0.011em',
  color: 'var(--mantine-color-text)',
  overflowWrap: 'anywhere',
} as const;

/** The description as it reads, in larger, dimmed text. */
const ledeType = {
  padding: 0,
  border: 0,
  minHeight: 0,
  fontSize: 'var(--mantine-font-size-lg)',
  lineHeight: 'var(--mantine-line-height-lg)',
  color: 'var(--mantine-color-dimmed)',
} as const;

/**
 * A document: its title, its description as the lede, and its body of text,
 * rows of charts, and link cards, in one column. Each chart runs when it comes
 * near the screen, a few at a time, with the values fixed for it. Edit writes
 * it in place, where it looks as it reads.
 */
export function DocumentPage() {
  const { documentId = '' } = useParams();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const state = useAppSelector((s) => s.document);
  const changed = useAppSelector((s) => hasDocumentChanges(s.document));
  /** Why it can't be saved yet: an image is still uploading, or didn't upload. */
  const waiting = useAppSelector((s) => {
    const keys = s.document.draft ? uploadsIn(s.document.draft.blocks) : [];
    if (keys.some((k) => s.document.uploads[k]?.kind === 'sending')) {
      return 'Wait for the images to finish uploading.';
    }
    return keys.length > 0 ? 'An image didn’t upload. Try again, or remove it.' : null;
  });
  const narrow = useMediaQuery(`(max-width: ${stackBelow - 1}px)`) ?? false;
  useRecordOpened(SearchKind.DOCUMENT, state.saved?.id === documentId ? documentId : null);
  const visit = useRef<{ queue: RunQueue; runs: Set<{ abort: () => void }> } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Each visit, such as from Browse, opens the document afresh, and runs its charts again.
  const openInEdit = (location.state as { edit?: boolean } | null)?.edit === true;
  useEffect(() => {
    const now = { queue: new RunQueue(runningAtOnce), runs: new Set<{ abort: () => void }>() };
    visit.current = now;
    const stop = () => {
      now.queue.clear();
      now.runs.forEach((run) => run.abort());
      visit.current = null;
      dispatch(chartRunsCancelled());
    };
    // Back from the chart editor, the document is still being written, and its draft stays.
    // Charts whose runs were cancelled on the way run again as they come near.
    const { draft, saved } = store.getState().document;
    if (saved && draft?.id === documentId) {
      return stop;
    }
    const opening = dispatch(openDocument(documentId));
    void opening.then((action) => {
      // A new document opens ready to write.
      if (openDocument.fulfilled.match(action) && openInEdit && atLeast(action.payload.document.access, 'editor')) {
        dispatch(editStarted());
      }
    });
    return () => {
      opening.abort();
      stop();
    };
    // Whether to edit is read once, as the document opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, location.key, dispatch]);

  // Reading, a chart's title opens it, to look further. The Viewer role never sees SQL, so has no editor.
  const role = useRole();
  const opens = useMemo(
    () => (role === 'viewer' ? undefined : (chartId: string) => `/documents/${documentId}/charts/${chartId}`),
    [role, documentId],
  );

  /**
   * Runs a chart that came near the screen, once a turn is free, unless it has
   * run this visit. The server runs a saved one itself; one only in the draft,
   * such as a copy, goes with its SQL.
   */
  const near = useCallback(
    (chartId: string) => {
      const now = visit.current;
      const document = store.getState().document;
      const { id, runs, draft } = document;
      if (!now || id !== documentId || runs[chartId]) {
        return;
      }
      const chart = draft && chartsOf(draft).find((c) => c.id === chartId);
      const unsaved = chart && !isSavedAsIs(document, chart);
      // A linked chart runs as the chart it links to, with the reader's own access.
      const linked = (draft ?? document.saved)?.blocks.some((b) => b.id === chartId && b.kind === 'link');
      dispatch(chartQueued({ documentId, chartId }));
      now.queue.add(() => {
        const run = linked
          ? dispatch(runLinkedChart(chartId))
          : unsaved
            ? dispatch(runUnsavedChart(chartId))
            : dispatch(runDocumentChart({ documentId, chartId }));
        now.runs.add(run);
        return run.finally(() => now.runs.delete(run));
      });
    },
    [documentId, dispatch, store],
  );

  /** Saves the draft. With overwrite, over what someone else saved since it was opened. */
  const save = async (overwrite = false) => {
    const { draft } = store.getState().document;
    if (!draft) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    const action = await dispatch(saveDocument({ draft, overwrite }));
    setSaving(false);
    if (saveDocument.rejected.match(action) && action.payload) {
      if (action.payload.conflict) {
        setDialog('conflict');
      } else {
        setSaveError(action.payload.message);
      }
    }
  };

  const saved = state.id === documentId ? state.saved : null;
  const draft = state.id === documentId ? state.draft : null;
  const canEdit = !!saved && atLeast(saved.access, 'editor');

  // E edits, as the button does. Mantine ignores keys typed into a field or the editor.
  useHotkeys([['e', () => canEdit && !draft && !dialog && dispatch(editStarted())]]);

  if (state.id === documentId && state.error) {
    return (
      <Callout kind="error" title="This document can’t be opened">
        {state.error}
      </Callout>
    );
  }
  if (!saved) {
    return <Loader aria-label="Loading document" />;
  }

  const cancel = () => {
    setSaveError(null);
    if (changed) {
      setDialog('discard');
    } else {
      dispatch(editCancelled());
    }
  };
  const close = () => setDialog(null);
  const shown = draft ?? saved;

  const actions = draft && (
    <>
      <Button variant="default" onClick={cancel} disabled={saving}>
        Cancel
      </Button>
      <Tooltip label={waiting} disabled={!waiting} withinPortal>
        {/* A disabled button gets no pointer events, so its wrapper shows why. */}
        <span>
          <Button onClick={() => void save()} loading={saving} disabled={!changed || !draft.name.trim() || !!waiting}>
            Save
          </Button>
        </span>
      </Tooltip>
    </>
  );

  return (
    <PageContext value={{ narrow, onNear: near }}>
      {/*
        Room below the end, so that the last of it can be scrolled up to the middle of the window.
        While editing, the space below the text gives the same room, and writes at the end when clicked.
      */}
      <Stack align="center" gap="lg" pb={draft ? undefined : '50vh'}>
        <Header
          document={shown}
          narrow={narrow}
          editing={draft !== null}
          canEdit={canEdit}
          onEdit={() => dispatch(editStarted())}
          onCopy={() => setDialog('copy')}
          onSettings={() => setDialog('settings')}
        />
        {saveError && (
          <Callout
            kind="error"
            w="100%"
            maw={textWidth}
            title="The document wasn’t saved"
            withCloseButton
            onClose={() => setSaveError(null)}
          >
            {saveError}
          </Callout>
        )}
        {draft ? (
          // Until the editor has loaded, the document shows as it reads, so nothing moves.
          <Suspense fallback={<Body blocks={withoutPending(draft.blocks)} narrow={narrow} onNear={near} />}>
            <DocumentEditor
              documentId={documentId}
              blocks={withoutPending(draft.blocks)}
              onWritten={(blocks: Block[]) => dispatch(documentWritten(blocks))}
              actions={actions}
            />
          </Suspense>
        ) : saved.blocks.length === 0 ? (
          <Card withBorder w="100%" maw={textWidth}>
            <Text c="dimmed" size="sm">
              This document is empty.
            </Text>
          </Card>
        ) : (
          // A new visit draws its charts anew, so each one asks to run again as it comes near.
          <Body key={location.key} blocks={saved.blocks} narrow={narrow} onNear={near} opens={opens} />
        )}

        <LeaveGuard
          unsaved={(s) => hasDocumentChanges(s.document)}
          within={`/documents/${documentId}`}
          what="this document"
          onLeave={() => dispatch(editCancelled())}
        />
        {dialog === 'discard' && (
          <Modal opened onClose={close} title="Discard changes?">
            <Stack>
              <Text size="sm">The document goes back to how it was last saved.</Text>
              <Group justify="flex-end">
                <Button variant="default" onClick={close}>
                  Keep editing
                </Button>
                <Button
                  color="red"
                  onClick={() => {
                    dispatch(editCancelled());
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
          <Modal opened onClose={close} title="Someone else saved this document">
            <Stack>
              <Text size="sm">
                Someone else made changes to this document since you opened it. Saving yours will overwrite their
                changes. Do you want to continue?
              </Text>
              <Group justify="flex-end">
                <Button variant="default" onClick={close}>
                  Cancel
                </Button>
                <Button variant="default" onClick={() => setDialog('copy')}>
                  Duplicate…
                </Button>
                <Button loading={saving} onClick={() => void save(true).then(close)}>
                  Save anyway
                </Button>
              </Group>
            </Stack>
          </Modal>
        )}
        {dialog === 'copy' && <DuplicateDialog document={shown} onClose={close} />}
        {dialog === 'settings' && (
          <SettingsPanel document={shown} editing={draft !== null} canEdit={canEdit} onClose={close} />
        )}
      </Stack>
    </PageContext>
  );
}

interface HeaderProps {
  document: Document;
  narrow: boolean;
  editing: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onCopy: () => void;
  onSettings: () => void;
}

/** The title, the lede, who made it, and when it changed. Editing writes them in place. */
function Header({ document: d, narrow, editing, canEdit, onEdit, onCopy, onSettings }: HeaderProps) {
  const dispatch = useAppDispatch();
  const role = useRole();
  const byline = [
    d.createdBy && (d.createdWith ? `By ${d.createdBy}, with ${d.createdWith}` : `By ${d.createdBy}`),
    d.updatedAt !== null && `Last changed ${changedFormat.format(d.updatedAt)}`,
  ].filter(Boolean);
  return (
    <Box component="header" w="100%" maw={textWidth} pos="relative">
      <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
        <Group gap="xs" align="flex-start" wrap="nowrap" miw={0} flex={editing ? 1 : undefined}>
          {/* In a wide window the arrow hangs in the margin, so the title lines up with the text below it. */}
          <Box pos={narrow ? undefined : 'absolute'} right={narrow ? undefined : `calc(100% + ${backRoom}px)`}>
            <BackToFolder folderId={d.folderId} />
          </Box>
          {editing ? (
            <Textarea
              aria-label="Title"
              variant="unstyled"
              autosize
              minRows={1}
              flex={1}
              value={d.name}
              onChange={(event) => dispatch(documentNamed(event.currentTarget.value.replace(/\n/g, ' ')))}
              maxLength={100}
              error={!d.name.trim() && 'Give the document a title.'}
              styles={{ input: titleType }}
            />
          ) : (
            <Title order={2} style={{ overflowWrap: 'anywhere' }}>
              {d.name}
            </Title>
          )}
        </Group>
        <Group gap={4} wrap="nowrap">
          <BookmarkButton target={{ kind: 'document', id: d.id, name: d.name }} />
          <ShareButton icon item={{ kind: 'document', id: d.id, name: d.name }} />
          <HeaderIconButton label="Settings" icon={CogIcon} onClick={onSettings} />
          {!editing && (
            <>
              {/* The Viewer role makes nothing, so it has nothing to copy to. */}
              {role !== 'viewer' && <HeaderIconButton label="Duplicate…" icon={DuplicateIcon} onClick={onCopy} />}
              <HeaderIconButton
                label="Edit"
                icon={PencilIcon}
                primary
                shortcut="E"
                disabledReason={canEdit ? undefined : 'You can only read this document.'}
                onClick={onEdit}
              />
            </>
          )}
        </Group>
      </Group>
      {editing ? (
        <Textarea
          aria-label="Description"
          placeholder="Description"
          variant="unstyled"
          autosize
          minRows={1}
          mt="xs"
          value={d.description}
          onChange={(event) => dispatch(documentDescribed(event.currentTarget.value))}
          maxLength={1000}
          styles={{ input: ledeType }}
        />
      ) : (
        d.description && (
          <Text size="lg" c="dimmed" mt="xs" style={{ whiteSpace: 'pre-wrap' }}>
            {d.description}
          </Text>
        )
      )}
      {byline.length > 0 && (
        <Text size="sm" c="dimmed" mt="xs">
          {byline.join(' · ')}
        </Text>
      )}
    </Box>
  );
}

const inText = (block: Block | undefined) => block?.kind === 'text' || block?.kind === 'table';

/**
 * The blocks as they read. A table is part of the text around it, so it's as
 * far from that text as a paragraph is, as in the editor, where it's written
 * among the text.
 */
function Body({ blocks, ...rest }: { blocks: Block[] } & Omit<BlockProps, 'block' | 'mt'>) {
  return (
    <Stack align="center" gap="lg" w="100%">
      {blocks.map((block, i) => {
        const before = blocks[i - 1];
        const tight = inText(block) && inText(before) && (block.kind === 'table' || before!.kind === 'table');
        // As far as one paragraph is from the next, in design/text.css.
        const mt = tight ? 'calc(12px - var(--mantine-spacing-lg))' : undefined;
        return <BlockView key={block.id} block={block} mt={mt} {...rest} />;
      })}
    </Stack>
  );
}

interface BlockProps {
  block: Block;
  /** Closer to the block before than blocks are. */
  mt?: string;
  narrow: boolean;
  onNear: (chartId: string) => void;
  /** Where a chart's title goes, to open it in the chart editor, if it does. */
  opens?: (chartId: string) => string;
}

function BlockView({ block, mt, narrow, onNear, opens }: BlockProps) {
  if (block.kind === 'text') {
    return (
      <Box w="100%" maw={textWidth} mt={mt}>
        <Suspense fallback={<Loader size="xs" aria-label="Loading text" />}>
          <Markdown text={block.markdown} fullWidthTables />
        </Suspense>
      </Box>
    );
  }
  if (block.kind === 'table') {
    return <DocumentTable block={block} mt={mt} />;
  }
  if (block.kind === 'link') {
    return (
      <Box w="100%" maw={isLinkedChart(block) ? rowWidth : textWidth}>
        <LinkCard block={block} />
      </Box>
    );
  }
  return <FigureRow block={block} narrow={narrow} onNear={onNear} opens={opens} />;
}

/**
 * Copies the document whole, beside the original unless another folder is
 * chosen: its text, charts, and link cards, but not who it's shared with.
 */
function DuplicateDialog({ document: d, onClose }: { document: Document; onClose: () => void }) {
  const { items } = useFolders();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  if (!items) {
    return null;
  }
  return (
    <CreateFolderDialog
      title="Duplicate document"
      action="Duplicate"
      allowTop={false}
      folders={items}
      // Shared on its own, its folder is hidden, so a copy goes to My Folder.
      initialLocation={d.folderId || (myFolderOf(items)?.id ?? '')}
      initialName={`${d.name} (copy)`.slice(0, 100)}
      onClose={onClose}
      onSubmit={async (folderId, name) => {
        const { document } = await documentClient.createDocument({ folderId, input: { ...toInput(d), name } });
        if (document) {
          // The changes are in the copy now, so leaving the original isn't losing them.
          dispatch(editCancelled());
          void navigate(`/documents/${document.id}`);
        }
      }}
    />
  );
}
