import { Button, CopyButton, Group, Loader, Modal, ScrollArea, Stack, Text } from '@mantine/core';
import { useEffect, useState } from 'react';

import { suggestionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';

/** What to give an AI app so that it works out the organization's context from its charts. */
export function GuideDialog({ onClose }: { onClose: () => void }) {
  const [guide, setGuide] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const loading = new AbortController();
    suggestionClient.getContextGuide({}, { signal: loading.signal }).then(
      (res) => setGuide(res.guide),
      (error: unknown) => !loading.signal.aborted && setFailure(errorMessage(error)),
    );
    return () => loading.abort();
  }, []);

  return (
    <Modal opened onClose={onClose} title="Set up from your charts" size="lg">
      <Stack>
        <Text size="sm">
          Your charts already have most of your definitions in their SQL. Paste this into an AI app that’s connected to
          Glint and may remember what you tell it. It reads the charts you trust, asks you where they disagree, and
          suggests what to add. Nothing is used until an admin approves it here.
        </Text>
        <Text size="sm" c="dimmed">
          In some apps, it’s also in the list of prompts, as Set up context.
        </Text>
        {failure && <Callout kind="error">{failure}</Callout>}
        {guide === null
          ? !failure && <Loader size="sm" aria-label="Loading the guide" />
          : (
              <ScrollArea.Autosize mah={280} type="auto" bg="var(--mantine-color-default-hover)" style={{ borderRadius: 'var(--mantine-radius-md)' }} tabIndex={0} role="region" aria-label="The guide">
                <Text size="xs" p="sm" style={{ whiteSpace: 'pre-wrap' }}>
                  {guide}
                </Text>
              </ScrollArea.Autosize>
            )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Close
          </Button>
          <CopyButton value={guide ?? ''}>
            {({ copied, copy }) => (
              <Button variant={copied ? 'light' : 'filled'} onClick={copy} disabled={guide === null}>
                {copied ? 'Copied' : 'Copy the guide'}
              </Button>
            )}
          </CopyButton>
        </Group>
      </Stack>
    </Modal>
  );
}
