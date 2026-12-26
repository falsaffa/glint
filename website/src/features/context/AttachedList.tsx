import { Anchor, Card, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { Link } from 'react-router';

import type { ContextAttachment } from '../../gen/glint/v1/context_pb';
import { attachedPath, kindOf, whatItIs, type Holder } from './attachments';

const about = (attachment: ContextAttachment) => whatItIs(kindOf(attachment), attachment.outline?.charts ?? []);

/** What's attached to an entry. Each opens on a page of its own, so that none runs until someone wants it. */
export function AttachedList({ attachments, holder }: { attachments: ContextAttachment[]; holder: Holder }) {
  if (attachments.length === 0) {
    return null;
  }
  return (
    <Stack gap="sm" role="group" aria-label="Attached">
      <Title order={4}>Attached</Title>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        {attachments.map((attachment) => (
          <Card
            key={attachment.id}
            component={Link}
            to={attachedPath(holder, attachment.id)}
            withBorder
            p="sm"
            className="glint-lift glint-card"
          >
            <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
              {attachment.name}
            </Text>
            <Text size="xs" c="dimmed" lineClamp={2}>
              {about(attachment)}
            </Text>
            {attachment.description && (
              <Text size="sm" mt={4} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {attachment.description}
              </Text>
            )}
          </Card>
        ))}
      </SimpleGrid>
    </Stack>
  );
}

/** One attachment in a comparison, which opens as it is on that side. */
export function AttachedSide({ attachment, holder, changed }: { attachment: ContextAttachment; holder: Holder; changed: boolean }) {
  return (
    <Stack gap={2}>
      <Anchor component={Link} to={attachedPath(holder, attachment.id)} size="sm" style={{ overflowWrap: 'anywhere' }}>
        {attachment.name}
      </Anchor>
      <Text size="xs" c="dimmed">
        {about(attachment)}
      </Text>
      {attachment.description && (
        <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {attachment.description}
        </Text>
      )}
      {changed && <Text size="xs">What’s in it differs. Open both to compare them.</Text>}
    </Stack>
  );
}
