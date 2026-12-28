import {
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
import { Callout } from '../../components/Callout';
import {
  ContextEvent,
  ContextStatus,
  ContextType,
  type ContextEntry,
  type ContextInput,
  type ContextSegment,
  type ContextVersion,
} from '../../gen/glint/v1/context_pb';
import type { Suggestion } from '../../gen/glint/v1/suggestion_pb';
import { useConnections } from '../connections/useConnections';
import { useRole } from '../session/useRole';
import { AttachedList } from './AttachedList';
import { CountRows } from './CountRows';
import {
  changesFrom,
  entryTypes,
  isOwn,
  listPath,
  nameOf,
  namesOf,
  placeOf,
  shareOwnPath,
  statusLabels,
  writtenDate,
  type ConnectionNames,
  type EntryType,
} from './entries';
import { FilteredMetricChart, writeConnectionToAddress } from './FilteredMetricChart';
import { suggestionPath, whatItDoes, whose } from './suggestions';
import { capitalized, useSegmentWords } from './useSegmentWords';

interface Opened {
  entry: ContextEntry;
  names: ConnectionNames;
  /** Empty if the history didn't load, which only it says. */
  versions: ContextVersion[];
}

/** One entry, the organization's or someone's own, at /context/{id}, with its SQL for those who can query its connections. */
export function ContextEntryPage() {
  const { entryId = '' } = useParams();
  const isAdmin = useRole() === 'admin';
  // Which kind each connection is, to word its segments.
  useConnections();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [archiving, setArchiving] = useState(false);
  /** Goes up to open it again, after it's confirmed or restored. */
  const [round, setRound] = useState(0);
  // For the charts' time zones.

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
  }, [entryId, round]);

  if (error?.id === entryId) {
    return (
      <Callout kind="error" title="The entry didn’t open" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">{error.message}</Text>
          <Button component={Link} to="/context" variant="default" size="xs">
            See all context
          </Button>
        </Stack>
      </Callout>
    );
  }
  if (opened?.entry.id !== entryId) {
    return <Loader aria-label="Opening the entry" />;
  }
  const { entry, names, versions } = opened;
  const content = entry.entry!;
  const personal = isOwn(entry);
  /** Whether the user changes it, rather than suggests a change. */
  const canChange = personal ? entry.mine : isAdmin;
  const archived = entry.archivedAt !== undefined;
  return (
    <Stack maw={820} mx="auto" gap="lg">
      {/* In a narrow window, the buttons go below. */}
      <Group justify="space-between" align="flex-start">
        <Group gap="xs" wrap="nowrap" align="flex-start" miw={0} flex="1 1 320px">
          <BackLink to={listPath(entry)} label="Back to Context" />
          <div>
            <Group gap="xs">
              <Title order={2} style={{ overflowWrap: 'anywhere' }}>
                {content.name}
              </Title>
              <Badge variant="light" tt="none">
                {entryTypes[content.type as EntryType]?.label}
              </Badge>
              {personal && (
                <Badge variant="outline" color="gray" tt="none">
                  {statusLabels[entry.status]}
                </Badge>
              )}
              {archived && (
                <Badge variant="outline" color="gray" tt="none">
                  Archived
                </Badge>
              )}
              {entry.changeSuggested && (
                <Badge variant="outline" tt="none">
                  Change suggested
                </Badge>
              )}
            </Group>
            <Text size="sm" c="dimmed">
              {personal && `${entry.mine ? 'Your own' : `${entry.owner}’s own`} · `}
              {content.everywhere ? 'Applies everywhere' : `Applies on ${placeOf(content, names)}`}
              {content.otherNames.length > 0 && ` · Also: ${content.otherNames.join(', ')}`}
            </Text>
          </div>
        </Group>
        <Group gap="xs" justify="flex-end">
          {!archived && (canChange || !personal) && (
            <>
              <Button variant="subtle" color="gray" onClick={() => setArchiving(true)}>
                {canChange ? 'Archive' : 'Suggest archiving'}
              </Button>
              <Button component={Link} to={`/context/${entry.id}/edit`} variant="default">
                {canChange ? 'Edit' : 'Suggest a change'}
              </Button>
            </>
          )}
          {personal && !archived && !entry.overruledBy && (isAdmin || entry.status === ContextStatus.CONFIRMED) && (
            <Button component={Link} to={shareOwnPath(entry.id)} variant="default">
              {isAdmin ? 'Add for everyone' : 'Suggest for everyone'}
            </Button>
          )}
        </Group>
      </Group>
      {archived && (
        <Archived
          entry={entry}
          through={personal ? versions[0]?.app : versions[0]?.approvedApp}
          canChange={canChange}
          onRestored={() => setRound(round + 1)}
        />
      )}
      {canChange && !archived && entry.status === ContextStatus.INFERRED && (
        <Confirm entry={entry} onConfirmed={() => setRound(round + 1)} />
      )}
      {entry.overruledBy && (
        <Callout kind="info" title="The organization’s is used">
          The organization has an entry by the same name, which AI apps use instead wherever it applies.{' '}
          <Anchor component={Link} to={`/context/${entry.overruledBy}`} size="sm">
            See the organization’s
          </Anchor>
        </Callout>
      )}
      {entry.needsAttention.length > 0 && (
        <Callout kind="warning" title="Needs attention">
          <List size="sm">
            {entry.needsAttention.map((what) => (
              <List.Item key={what}>{what}</List.Item>
            ))}
          </List>
        </Callout>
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
      <AttachedList attachments={content.attachments} holder={{ contextId: entry.id }} />
      <History versions={versions} personal={personal} />
      {archiving && canChange && <ArchiveDialog entry={entry} onClose={() => setArchiving(false)} />}
      {archiving && !canChange && <SuggestArchivingDialog entry={entry} onClose={() => setArchiving(false)} />}
    </Stack>
  );
}

/** Which rows of a table a segment is, and how many of them match, when asked. */
function SegmentCondition({ segment }: { segment: ContextSegment }) {
  const words = useSegmentWords(segment.connectionId);
  return (
    <>
      <Text size="sm">
        {capitalized(words.rows)} of <Code>{segment.table}</Code> {words.joins}
      </Text>
      <Code block aria-label="Condition">
        {segment.condition}
      </Code>
      {segment.connectionId && (
        <CountRows
          connectionId={segment.connectionId}
          table={segment.table}
          condition={segment.condition}
          rows={words.rows}
        />
      )}
    </>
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
        {segment && <SegmentCondition segment={segment} />}
        {chart && (
          <>
            {chart.connectionId && <FilteredMetricChart key={chart.connectionId} chart={chart} />}
            <Text size="sm" c="dimmed">
              {chart.addsUp
                ? 'Its periods add up into longer ones.'
                : 'Its periods can’t be added up into longer ones.'}
            </Text>
            <Code block aria-label="SQL">
              {chart.query}
            </Code>
          </>
        )}
      </Stack>
    </Card>
  );
}

/** What a version says when it isn't what it changed. */
const happened: Partial<Record<ContextEvent, string>> = {
  [ContextEvent.ARCHIVED]: 'Archived it',
  [ContextEvent.RESTORED]: 'Restored it',
};

function History({ versions, personal }: { versions: ContextVersion[]; personal: boolean }) {
  return (
    <Stack gap="sm">
      <Title order={4}>History</Title>
      <Timeline bulletSize={14} lineWidth={2} aria-label="History">
        {versions.map(({ version, entry, reason, savedBy, savedAt, suggestedBy, app, approvedApp, event }, i) => {
          const before = versions[i + 1]?.entry;
          return (
            <Timeline.Item key={String(version)} title={<Text size="sm">{happened[event] ?? changesFrom(before, entry!)}</Text>}>
              {reason && <Text size="sm">“{reason}”</Text>}
              {before && before.meaning !== entry!.meaning && (
                <Text size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  It was: {before.meaning}
                </Text>
              )}
              <Text size="xs" c="dimmed">
                {personal
                  ? whose({ suggestedBy: savedBy, app })
                  : suggestedBy || app
                  ? `Suggested by ${whose({ suggestedBy, app })} · approved by ${whose({ suggestedBy: savedBy || 'someone who left', app: approvedApp })}`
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

/** Asks whether what an AI app worked out is right. */
function Confirm({ entry, onConfirmed }: { entry: ContextEntry; onConfirmed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    try {
      await contextClient.saveContext({ id: entry.id, version: entry.version, input: entry.entry, confirmed: true });
      onConfirmed();
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Callout kind="info" title="Is this right?">
      <Stack gap="sm" align="flex-start">
        <Text size="sm">An AI app worked this out from what you said. Confirm it, edit it, or archive it.</Text>
        {failure && (
          <Text size="sm" c="red">
            {failure}
          </Text>
        )}
        <Button size="xs" loading={busy} onClick={() => void confirm()}>
          Confirm
        </Button>
      </Stack>
    </Callout>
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
    <Callout kind="info" title="Waiting for an admin">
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
    </Callout>
  );
}

/** Asks admins to archive an entry, for everyone else. */
function SuggestArchivingDialog({ entry, onClose }: { entry: ContextEntry; onClose: () => void }) {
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
    <Modal opened onClose={onClose} title={`Suggest archiving ${entry.entry!.name}?`}>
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
        {failure && <Callout kind="error">{failure}</Callout>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!reason.trim()} onClick={() => void suggest()}>
            Suggest archiving it
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Says that an entry is out of use, for whoever opens it from a link, and brings it back. */
interface ArchivedProps {
  entry: ContextEntry;
  /** The AI app it was archived through, if any. */
  through?: string;
  canChange: boolean;
  onRestored: () => void;
}

function Archived({ entry, through = '', canChange, onRestored }: ArchivedProps) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const restore = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await contextClient.restoreContext({ id: entry.id });
      onRestored();
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Callout kind="info" title={`Archived by ${whose({ suggestedBy: entry.archivedBy || 'someone who left', app: through })} · ${writtenDate(entry.archivedAt)}`}>
      <Stack gap="sm" align="flex-start">
        <Text size="sm">AI apps don’t use it, and its name is free for another entry. This is what it said.</Text>
        {failure && (
          <Text size="sm" c="red">
            {failure}
          </Text>
        )}
        {canChange && (
          <Group gap="xs">
            <Button size="xs" loading={busy} onClick={() => void restore()}>
              Restore
            </Button>
            <Button size="xs" variant="subtle" color="red" onClick={() => setDeleting(true)}>
              Delete for good
            </Button>
          </Group>
        )}
      </Stack>
      {deleting && <DeleteDialog entry={entry} onClose={() => setDeleting(false)} />}
    </Callout>
  );
}

/** Takes an entry out of use. */
function ArchiveDialog({ entry, onClose }: { entry: ContextEntry; onClose: () => void }) {
  const navigate = useNavigate();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const archive = async () => {
    setBusy(true);
    try {
      await contextClient.archiveContext({ id: entry.id, reason });
      await navigate(listPath(entry));
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`Archive ${entry.entry!.name}?`}>
      <Stack>
        <Text size="sm">
          {isOwn(entry)
            ? 'Your AI apps stop using it. Its history is kept, and you can restore it.'
            : 'AI apps stop using it. Its history is kept, and you can restore it. Charts that already follow it don’t change.'}
        </Text>
        <Textarea
          label="Why"
          description="Optional. It’s kept in the history"
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          autosize
          minRows={2}
          data-autofocus
        />
        {failure && <Callout kind="error">{failure}</Callout>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={busy} onClick={() => void archive()}>
            Archive entry
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** Deletes an archived entry, which can't be undone. */
function DeleteDialog({ entry, onClose }: { entry: ContextEntry; onClose: () => void }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    try {
      await contextClient.deleteContext({ id: entry.id });
      await navigate(listPath(entry));
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title={`Delete ${entry.entry!.name} for good?`}>
      <Stack>
        <Text size="sm">Its history goes too, and nobody can bring it back.</Text>
        {failure && <Callout kind="error">{failure}</Callout>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="red" loading={busy} onClick={() => void remove()}>
            Delete for good
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
