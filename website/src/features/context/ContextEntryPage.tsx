import {
  Alert,
  Anchor,
  Badge,
  Button,
  Card,
  Code,
  Group,
  List,
  Loader,
  Modal,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
  Timeline,
  Title,
} from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { contextClient, suggestionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { BackLink } from '../../components/BackLink';
import { ContextType, type ContextEntry, type ContextInput, type ContextVersion } from '../../gen/glint/v1/context_pb';
import type { Suggestion } from '../../gen/glint/v1/suggestion_pb';
import { useConnections } from '../connections/useConnections';
import { useRole } from '../session/useRole';
import { CountRows } from './CountRows';
import { changesFrom, entryTypes, nameOf, namesOf, placeOf, writtenDate, type ConnectionNames, type EntryType } from './entries';
import { FilteredMetricChart, writeConnectionToAddress } from './FilteredMetricChart';
import { suggestionPath, whatItDoes, whose } from './suggestions';

interface Opened {
  entry: ContextEntry;
  names: ConnectionNames;
  /** Empty if the history didn't load, which only it says. */
  versions: ContextVersion[];
}

/** One entry of the organization's context, at /context/{id}, with its SQL for those who can query its connections. */
export function ContextEntryPage() {
  const { entryId = '' } = useParams();
  const isAdmin = useRole() === 'admin';
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // For the charts' time zones.
  useConnections();

  useEffect(() => {
    const opening = new AbortController();
    const { signal } = opening;
    void (async () => {
      try {
        const [{ entries, connections }, { versions }] = await Promise.all([
          contextClient.getContext({ ids: [entryId] }, { signal }),
          contextClient.listContextVersions({ id: entryId }, { signal }),
        ]);
        const [entry] = entries;
        if (entry && !signal.aborted) {
          setOpened({ entry, names: namesOf(connections), versions });
        }
      } catch (problem) {
        if (!signal.aborted) {
          setError({ id: entryId, message: errorMessage(problem) });
        }
      }
    })();
    return () => opening.abort();
  }, [entryId]);

  if (error?.id === entryId) {
    return (
      <Alert color="red" title="The entry didn’t open" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">{error.message}</Text>
          <Button component={Link} to="/context" variant="default" size="xs">
            See all context
          </Button>
        </Stack>
      </Alert>
    );
  }
  if (opened?.entry.id !== entryId) {
    return <Loader aria-label="Opening the entry" />;
  }
  const { entry, names, versions } = opened;
  const content = entry.entry!;
  return (
    <Stack maw={820} mx="auto" gap="lg">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        <Group gap="xs" wrap="nowrap" align="flex-start" miw={0}>
          <BackLink to="/context" label="Back to Context" />
          <div>
            <Group gap="xs">
              <Title order={2} style={{ overflowWrap: 'anywhere' }}>
                {content.name}
              </Title>
              <Badge variant="light" tt="none">
                {entryTypes[content.type as EntryType]?.label}
              </Badge>
              {entry.changeSuggested && (
                <Badge variant="outline" tt="none">
                  Change suggested
                </Badge>
              )}
            </Group>
            <Text size="sm" c="dimmed">
              {content.everywhere ? 'Applies everywhere' : `Applies on ${placeOf(content, names)}`}
              {content.otherNames.length > 0 && ` · Also: ${content.otherNames.join(', ')}`}
            </Text>
          </div>
        </Group>
        <Group gap="xs" wrap="nowrap">
          <Button variant="subtle" color="red" onClick={() => setDeleting(true)}>
            {isAdmin ? 'Delete' : 'Suggest removing'}
          </Button>
          <Button component={Link} to={`/context/${entry.id}/edit`} variant="default">
            {isAdmin ? 'Edit' : 'Suggest a change'}
          </Button>
        </Group>
      </Group>
      {entry.needsAttention.length > 0 && (
        <Alert color="yellow" title="Needs attention">
          <List size="sm">
            {entry.needsAttention.map((what) => (
              <List.Item key={what}>{what}</List.Item>
            ))}
          </List>
        </Alert>
      )}
      {entry.changeSuggested && isAdmin && <Waiting entryId={entry.id} />}
      <Text style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{content.meaning}</Text>
      <Sql key={entry.id} content={content} names={names} />
      {content.tables.length > 0 && (
        <Text size="sm">
          About{' '}
          {content.tables.map(({ connectionId, table }, i) => (
            <span key={`${connectionId} ${table}`}>
              {i > 0 && ', '}
              <Code>{table}</Code> in {nameOf(names, connectionId)}
            </span>
          ))}
        </Text>
      )}
      {entry.moreHidden && (
        <Text size="sm" c="dimmed">
          It has more, for databases that you can’t query.
        </Text>
      )}
      <History versions={versions} />
      {deleting && isAdmin && <DeleteDialog entry={entry} onClose={() => setDeleting(false)} />}
      {deleting && !isAdmin && <SuggestRemovingDialog entry={entry} onClose={() => setDeleting(false)} />}
    </Stack>
  );
}

/** A segment's condition or a metric's chart, for one connection at a time. */
function Sql({ content, names }: { content: ContextInput; names: ConnectionNames }) {
  const list = content.type === ContextType.METRIC ? content.charts : content.segments;
  // An AI app's link says which connection it means.
  const [chosen, setChosen] = useState(() => new URLSearchParams(window.location.search).get('connection'));
  const index = Math.max(0, list.findIndex(({ connectionId }) => connectionId === chosen));
  if (list.length === 0) {
    return null;
  }
  const segment = content.type === ContextType.SEGMENT ? content.segments[index] : undefined;
  const chart = content.type === ContextType.METRIC ? content.charts[index] : undefined;
  return (
    <Card withBorder>
      <Stack>
        {list.length > 1 ? (
          <SegmentedControl
            aria-label="Connection"
            data={list.map(({ connectionId }, i) => ({ value: String(i), label: nameOf(names, connectionId) }))}
            value={String(index)}
            onChange={(i) => {
              setChosen(list[Number(i)]!.connectionId);
              writeConnectionToAddress(list[Number(i)]!.connectionId);
            }}
            style={{ alignSelf: 'flex-start' }}
          />
        ) : (
          <Text size="sm" fw={600}>
            {nameOf(names, list[0]!.connectionId)}
          </Text>
        )}
        {segment && (
          <>
            <Text size="sm">
              Rows of <Code>{segment.table}</Code> where
            </Text>
            <Code block aria-label="Condition">
              {segment.condition}
            </Code>
            {segment.connectionId && (
              <CountRows connectionId={segment.connectionId} table={segment.table} condition={segment.condition} />
            )}
          </>
        )}
        {chart && (
          <>
            {chart.connectionId && <FilteredMetricChart key={chart.connectionId} chart={chart} />}
            <Text size="sm" c="dimmed">
              {chart.addsUp
                ? 'Its periods add up into longer ones.'
                : 'Its periods can’t be added up into longer ones.'}
            </Text>
            <Code block aria-label="SQL">
              {chart.sql}
            </Code>
          </>
        )}
      </Stack>
    </Card>
  );
}

function History({ versions }: { versions: ContextVersion[] }) {
  return (
    <Stack gap="sm">
      <Title order={4}>History</Title>
      <Timeline bulletSize={14} lineWidth={2} aria-label="History">
        {versions.map(({ version, entry, reason, savedBy, savedAt, suggestedBy, app }, i) => {
          const before = versions[i + 1]?.entry;
          return (
            <Timeline.Item key={String(version)} title={<Text size="sm">{changesFrom(before, entry!)}</Text>}>
              {reason && <Text size="sm">“{reason}”</Text>}
              {before && before.meaning !== entry!.meaning && (
                <Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  It was: {before.meaning}
                </Text>
              )}
              <Text size="xs" c="dimmed">
                {suggestedBy || app
                  ? `Suggested by ${whose({ suggestedBy, app })} · approved by ${savedBy || 'someone who left'}`
                  : savedBy || 'Someone who left'}{' '}
                · {writtenDate(savedAt)}
              </Text>
            </Timeline.Item>
          );
        })}
      </Timeline>
    </Stack>
  );
}

/** Links an admin to the suggestions about an entry. */
function Waiting({ entryId }: { entryId: string }) {
  const [list, setList] = useState<Suggestion[]>([]);
  useEffect(() => {
    const loading = new AbortController();
    suggestionClient.listSuggestions({}, { signal: loading.signal }).then(
      ({ suggestions }) => setList(suggestions.filter((s) => s.entryId === entryId)),
      // The Context page lists them too, and says if they don't load.
      () => {},
    );
    return () => loading.abort();
  }, [entryId]);
  if (list.length === 0) {
    return null;
  }
  return (
    <Alert title="Waiting for an admin">
      <List size="sm">
        {list.map((suggestion) => (
          <List.Item key={suggestion.id}>
            <Anchor component={Link} to={suggestionPath(suggestion.id)} size="sm">
              {whatItDoes(suggestion)}
            </Anchor>
            , from {whose(suggestion)}
          </List.Item>
        ))}
      </List>
    </Alert>
  );
}

/** Asks admins to delete an entry, for everyone else. */
function SuggestRemovingDialog({ entry, onClose }: { entry: ContextEntry; onClose: () => void }) {
  const navigate = useNavigate();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const suggest = async () => {
    setBusy(true);
    try {
      const { id } = await suggestionClient.suggestContext({ id: entry.id, version: entry.version, remove: true, reason });
      await navigate(suggestionPath(id));
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`Suggest removing ${entry.entry!.name}?`}>
      <Stack>
        <Textarea
          label="Why"
          description="An admin reads it, and decides"
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          autosize
          minRows={2}
          data-autofocus
        />
        {failure && <Alert color="red">{failure}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!reason.trim()} onClick={() => void suggest()}>
            Suggest removing it
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function DeleteDialog({ entry, onClose }: { entry: ContextEntry; onClose: () => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    try {
      await contextClient.deleteContext({ id: entry.id });
      await navigate('/context');
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`Delete ${entry.entry!.name}?`}>
      <Stack>
        <Text size="sm">
          Its history goes too, and AI apps stop using it. Charts that already follow it don’t change.
        </Text>
        {failure && <Alert color="red">{failure}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" loading={busy} onClick={() => void remove()}>
            Delete entry
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
