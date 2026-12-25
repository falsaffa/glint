import { Alert, Box, Card, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { lazy, Suspense, useCallback, useEffect, useRef } from 'react';
import { useLocation, useParams } from 'react-router';

import { BackToFolder } from '../../components/BackLink';
import { SearchKind } from '../../gen/glint/v1/search_pb';
import { useAppDispatch, useAppSelector, useAppStore } from '../../store';
import { BookmarkButton } from '../bookmarks/BookmarkButton';
import { ShareButton } from '../folders/ShareButton';
import { useRecordOpened } from '../search/useRecordOpened';
import {
  chartQueued,
  chartRunsCancelled,
  openDocument,
  periodInWords,
  runDocumentChart,
  runningAtOnce,
  type Block,
  type Document,
} from './documentSlice';
import { ChartFigure } from './ChartFigure';
import { LinkCard } from './LinkCard';
import { RunQueue } from './runQueue';

// Only documents with text need it.
const Markdown = lazy(() => import('../../components/Markdown'));

/** Lines of text stay short enough to read comfortably. */
export const textWidth = 680;
/** Rows of figures can be wider, so that two side by side aren't cramped. */
export const rowWidth = 1040;
/** Below this, rows stack: each figure takes the full width. */
const stackBelow = 768;

/** The room between the back arrow and the title, when the arrow hangs in the margin. */
const backRoom = 8;

const changedFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/**
 * A document: its title, its description as the lede, and its body of text,
 * rows of charts, and link cards, in one column. Each chart runs when it comes
 * near the screen, a few at a time, with the values fixed for it.
 */
export function DocumentPage() {
  const { documentId = '' } = useParams();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const state = useAppSelector((s) => s.document);
  const narrow = useMediaQuery(`(max-width: ${stackBelow - 1}px)`) ?? false;
  useRecordOpened(SearchKind.DOCUMENT, state.saved?.id === documentId ? documentId : null);
  const visit = useRef<{ queue: RunQueue; runs: Set<{ abort: () => void }> } | null>(null);

  // Each visit, such as from Browse, opens the document afresh, and runs its charts again.
  useEffect(() => {
    const now = { queue: new RunQueue(runningAtOnce), runs: new Set<{ abort: () => void }>() };
    visit.current = now;
    const opening = dispatch(openDocument(documentId));
    return () => {
      opening.abort();
      now.queue.clear();
      now.runs.forEach((run) => run.abort());
      visit.current = null;
      dispatch(chartRunsCancelled());
    };
  }, [documentId, location.key, dispatch]);

  /** Runs a chart that came near the screen, once a turn is free, unless it has run this visit. */
  const near = useCallback(
    (chartId: string) => {
      const now = visit.current;
      const { id, runs } = store.getState().document;
      if (!now || id !== documentId || runs[chartId]) {
        return;
      }
      dispatch(chartQueued({ documentId, chartId }));
      now.queue.add(() => {
        const run = dispatch(runDocumentChart({ documentId, chartId }));
        now.runs.add(run);
        return run.finally(() => now.runs.delete(run));
      });
    },
    [documentId, dispatch, store],
  );

  if (state.id === documentId && state.error) {
    return (
      <Alert color="red" title="This document can’t be opened">
        {state.error}
      </Alert>
    );
  }
  const saved = state.id === documentId ? state.saved : null;
  if (!saved) {
    return <Loader aria-label="Loading document" />;
  }
  return (
    <Stack align="center" gap="lg">
      <Header document={saved} narrow={narrow} />
      {saved.blocks.length === 0 ? (
        <Card withBorder w="100%" maw={textWidth}>
          <Text c="dimmed" size="sm">
            This document is empty.
          </Text>
        </Card>
      ) : (
        // A new visit draws its charts anew, so each one asks to run again as it comes near.
        <Stack key={location.key} align="center" gap="lg" w="100%">
          {saved.blocks.map((block) => (
            <BlockView key={block.id} block={block} narrow={narrow} onNear={near} />
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/** The title, the lede, who made it, when it changed, and the days it's about. */
function Header({ document: d, narrow }: { document: Document; narrow: boolean }) {
  const byline = [
    d.createdBy && (d.createdWith ? `By ${d.createdBy}, with ${d.createdWith}` : `By ${d.createdBy}`),
    d.updatedAt !== null && `Last changed ${changedFormat.format(d.updatedAt)}`,
    d.period && `About ${periodInWords(d.period)}`,
  ].filter(Boolean);
  return (
    <Box component="header" w="100%" maw={textWidth} pos="relative">
      <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
        <Group gap="xs" align="flex-start" wrap="nowrap" miw={0}>
          {/* In a wide window the arrow hangs in the margin, so the title lines up with the text below it. */}
          <Box pos={narrow ? undefined : 'absolute'} right={narrow ? undefined : `calc(100% + ${backRoom}px)`}>
            <BackToFolder folderId={d.folderId} />
          </Box>
          <Title order={2} style={{ overflowWrap: 'anywhere' }}>
            {d.name}
          </Title>
        </Group>
        <Group gap="xs" wrap="nowrap">
          <BookmarkButton target={{ kind: 'document', id: d.id, name: d.name }} />
          <ShareButton item={{ kind: 'document', id: d.id, name: d.name }} />
        </Group>
      </Group>
      {d.description && (
        <Text size="lg" c="dimmed" mt="xs" style={{ whiteSpace: 'pre-wrap' }}>
          {d.description}
        </Text>
      )}
      {byline.length > 0 && (
        <Text size="sm" c="dimmed" mt="xs">
          {byline.join(' · ')}
        </Text>
      )}
    </Box>
  );
}

interface BlockProps {
  block: Block;
  narrow: boolean;
  onNear: (chartId: string) => void;
}

function BlockView({ block, narrow, onNear }: BlockProps) {
  if (block.kind === 'text') {
    return (
      <Box w="100%" maw={textWidth}>
        <Suspense fallback={<Loader size="xs" aria-label="Loading text" />}>
          <Markdown text={block.markdown} />
        </Suspense>
      </Box>
    );
  }
  if (block.kind === 'link') {
    return (
      <Box w="100%" maw={textWidth}>
        <LinkCard block={block} />
      </Box>
    );
  }
  const { figures, split, height } = block;
  return (
    <Box
      w="100%"
      maw={rowWidth}
      display="flex"
      style={{ flexDirection: narrow ? 'column' : 'row', gap: 'var(--mantine-spacing-md)' }}
    >
      {figures.map((figure, i) => (
        <Box
          key={figure.chart.id}
          miw={0}
          // Two side by side share the width as the split says, in twelfths.
          style={{ flex: narrow || figures.length === 1 ? '1 1 100%' : `${i === 0 ? split : 12 - split} 1 0` }}
        >
          <ChartFigure chart={figure.chart} height={height} onNear={onNear} />
        </Box>
      ))}
    </Box>
  );
}
