import { Text } from '@mantine/core';
import { useMemo } from 'react';

import { DocumentBody, useNarrow } from '../documents/DocumentBody';
import { useAppSelector } from '../../store';
import type { Document } from '../documents/documentSlice';
import { PageContext } from '../documents/FigureRow';
import { OwnDocument, useOwnRuns } from '../documents/ownDocument';
import { hiddenReason } from './attachments';

const noUploads = { available: false, throughGlint: false };

/** An entry's copy of a document, as it reads. */
export function AttachedDocument({ document }: { document: Document }) {
  return (
    <OwnDocument document={document} imageUploads={noUploads} editing={false}>
      <Reading />
    </OwnDocument>
  );
}

function Reading() {
  const narrow = useNarrow();
  const onNear = useOwnRuns();
  const blocks = useAppSelector((s) => s.document.saved!.blocks);
  const page = useMemo(() => ({ narrow, onNear, hidden: hiddenReason }), [narrow, onNear]);
  if (blocks.length === 0) {
    return (
      <Text size="sm" c="dimmed">
        This document is empty.
      </Text>
    );
  }
  return (
    <PageContext value={page}>
      <DocumentBody blocks={blocks} narrow={narrow} onNear={onNear} />
    </PageContext>
  );
}
