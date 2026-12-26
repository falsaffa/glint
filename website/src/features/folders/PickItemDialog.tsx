import { Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';

import { Callout } from '../../components/Callout';
import { FolderItems } from './FolderItems';

interface Props {
  /** What to pick. */
  kind: 'chart' | 'dashboard' | 'document';
  title: string;
  /** What picking one does with it. */
  about: string;
  /** Copies it. It returns why it couldn't, or null once it's done. */
  onPick: (id: string) => Promise<string | null>;
  onClose: () => void;
}

/** Picks a saved chart, a dashboard, or a document to copy, from any folder the user can see. */
export function PickItemDialog({ kind, title, about, onPick, onClose }: Props) {
  const [copying, setCopying] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const copy = async (id: string) => {
    setCopying(id);
    setFailure(null);
    const problem = await onPick(id);
    setCopying(null);
    if (problem) {
      setFailure(problem);
    } else {
      onClose();
    }
  };

  return (
    <Modal opened onClose={onClose} title={title} size="xl">
      <Stack>
        <Text size="sm" c="dimmed">
          {about}
        </Text>
        {failure && <Callout kind="error">{failure}</Callout>}
        <FolderItems kind={kind} action="Copy" busy={copying} onChoose={({ id }) => void copy(id)} />
      </Stack>
    </Modal>
  );
}
