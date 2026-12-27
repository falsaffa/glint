import { Badge, Box, Button, Card, Code, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';

import { contextClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { BackLink } from '../../components/BackLink';
import { Callout } from '../../components/Callout';
import type {
  AttachedDashboard as AttachedDashboardMessage,
  AttachedDocument as AttachedDocumentMessage,
  ContextAttachment,
} from '../../gen/glint/v1/context_pb';
import { useNarrow } from '../documents/DocumentBody';
import { textWidth } from '../documents/FigureRow';
import { AttachedDashboard } from './AttachedDashboard';
import { AttachedDocument } from './AttachedDocument';
import { dashboardFrom, documentFrom, hiddenReason, kindLabels, kindOf } from './attachments';
import { nameOf, namesOf, type ConnectionNames } from './entries';
import { FilteredMetricChart } from './FilteredMetricChart';
import { suggestionPath } from './suggestions';

/**
 * A chart, dashboard, or document attached to an entry, at
 * /context/{id}/attached/{id}, or as a suggestion would have it, at
 * /context/suggestions/{id}/attached/{id}.
 */
export function AttachedPage() {
  const { entryId = '', suggestionId = '', attachmentId = '' } = useParams();
  const key = `${entryId} ${suggestionId} ${attachmentId}`;
  const [opened, setOpened] = useState<{ key: string; attachment: ContextAttachment; names: ConnectionNames } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  useEffect(() => {
    const opening = new AbortController();
    contextClient
      .getContextAttachment({ contextId: entryId, suggestionId, id: attachmentId }, { signal: opening.signal })
      .then(
        ({ attachment, connections }) => setOpened({ key, attachment: attachment!, names: namesOf(connections) }),
        (problem: unknown) => !opening.signal.aborted && setError({ key, message: errorMessage(problem) }),
      );
    return () => opening.abort();
  }, [key, entryId, suggestionId, attachmentId]);

  const narrow = useNarrow();

  const back = suggestionId ? suggestionPath(suggestionId) : `/context/${entryId}`;
  const what = suggestionId ? 'suggestion' : 'entry';
  if (error?.key === key) {
    return (
      <Callout kind="error" title="The attachment didn’t open" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">{error.message}</Text>
          <Button component={Link} to={back} variant="default" size="xs">
            Back to the {what}
          </Button>
        </Stack>
      </Callout>
    );
  }
  if (opened?.key !== key) {
    return <Loader aria-label="Opening the attachment" />;
  }
  const { attachment, names } = opened;
  const { content } = attachment;
  // Above a document, the title lines up with its text, and in a wide window the arrow hangs in the margin, as on its own page.
  const column = content.case === 'document' ? { w: '100%', maw: textWidth, mx: 'auto' } : {};
  const hangs = content.case === 'document' && !narrow;
  return (
    <Stack gap="lg" {...(content.case === 'chart' && { maw: 820, mx: 'auto' })}>
      <Group gap="xs" wrap="nowrap" align="flex-start" pos="relative" {...column}>
        <Box {...(hangs && { pos: 'absolute', right: 'calc(100% + 8px)' })}>
          <BackLink to={back} label={`Back to the ${what}`} />
        </Box>
        <div>
          <Group gap="xs">
            <Title order={2} style={{ overflowWrap: 'anywhere' }}>
              {attachment.name}
            </Title>
            <Badge variant="light" tt="none">
              {`Attached ${kindLabels[kindOf(attachment)].toLowerCase()}`}
            </Badge>
          </Group>
          <Text size="sm" c="dimmed">
            The entry’s own copy, which changes only with the entry.
          </Text>
        </div>
      </Group>
      {attachment.description && (
        <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} {...column}>
          {attachment.description}
        </Text>
      )}
      {content.case === 'chart' && (
        <Card withBorder>
          <Stack>
            <Text size="sm" fw={600}>
              {nameOf(names, content.value.connectionId)}
            </Text>
            {content.value.query ? (
              <>
                {content.value.canQuery && <FilteredMetricChart chart={content.value} />}
                <Code block aria-label="SQL">
                  {content.value.query}
                </Code>
              </>
            ) : (
              <Text size="sm" c="dimmed">
                {hiddenReason({ sql: content.value.query, connectionId: content.value.connectionId })}
              </Text>
            )}
          </Stack>
        </Card>
      )}
      {content.case === 'dashboard' && <Copy key={key} name={attachment.name} content={content.value} />}
      {content.case === 'document' && <DocumentCopy key={key} name={attachment.name} content={content.value} />}
    </Stack>
  );
}

function Copy({ name, content }: { name: string; content: AttachedDashboardMessage }) {
  const dashboard = useMemo(() => dashboardFrom(name, content), [name, content]);
  return <AttachedDashboard dashboard={dashboard} />;
}

function DocumentCopy({ name, content }: { name: string; content: AttachedDocumentMessage }) {
  const document = useMemo(() => documentFrom(name, content), [name, content]);
  return <AttachedDocument document={document} />;
}
