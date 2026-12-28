import { Anchor, Blockquote, Button, Group, List, Loader, Modal, Stack, Text, Textarea, Title } from '@mantine/core';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';

import { suggestionClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { BackLink } from '../../components/BackLink';
import { Callout } from '../../components/Callout';
import {
  SuggestionKind,
  SuggestionStatus,
  type AffectedChart,
  type GetSuggestionResponse,
  type ListAffectedChartsResponse,
} from '../../gen/glint/v1/suggestion_pb';
import { useConnections } from '../connections/useConnections';
import { useRole } from '../session/useRole';
import { Compare } from './Compare';
import { namesOf, writtenDate } from './entries';
import { suggestionPath, whatItDoes, whose } from './suggestions';

/** One suggestion, at /context/suggestions/{id}: what it changes, for an admin to decide on, and for whoever made it. */
export function SuggestionPage() {
  const { suggestionId = '' } = useParams();
  const isAdmin = useRole() === 'admin';
  // Which kind each connection is, to word its segments.
  useConnections();
  const navigate = useNavigate();
  const [opened, setOpened] = useState<GetSuggestionResponse | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<'approve' | 'withdraw' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  /** Goes up to open it again, after it's decided on or its entry changed. */
  const [round, setRound] = useState(0);
  // For the charts' time zones.

  useEffect(() => {
    const opening = new AbortController();
    suggestionClient.getSuggestion({ id: suggestionId }, { signal: opening.signal }).then(
      setOpened,
      (problem: unknown) => !opening.signal.aborted && setError({ id: suggestionId, message: errorMessage(problem) }),
    );
    return () => opening.abort();
  }, [suggestionId, round]);

  if (error?.id === suggestionId) {
    return (
      <Callout kind="error" title="The suggestion didn’t open" maw={560}>
        <Stack align="flex-start" gap="sm">
          <Text size="sm">{error.message}</Text>
          <Button component={Link} to="/context" variant="default" size="xs">
            See all context
          </Button>
        </Stack>
      </Callout>
    );
  }
  if (opened?.suggestion?.id !== suggestionId) {
    return <Loader aria-label="Opening the suggestion" />;
  }
  const { suggestion, input, entry, changedSince, moreHidden, connections } = opened;
  const waits = suggestion.status === SuggestionStatus.OPEN;
  const removes = suggestion.kind === SuggestionKind.REMOVE;

  const act = async (what: 'approve' | 'withdraw') => {
    setBusy(what);
    setFailure(null);
    try {
      if (what === 'withdraw') {
        await suggestionClient.withdrawSuggestion({ id: suggestionId });
        await navigate('/context');
        return;
      }
      const { entryId } = await suggestionClient.approveSuggestion({ id: suggestionId, version: entry?.version });
      await navigate(entryId ? `/context/${entryId}` : '/context');
    } catch (problem) {
      setFailure(errorMessage(problem));
      setBusy(null);
      setRound(round + 1);
    }
  };

  return (
    <Stack maw={900} mx="auto" gap="lg">
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <BackLink to="/context?show=suggestions" label="Back to suggestions" />
        <div>
          <Title order={2} style={{ overflowWrap: 'anywhere' }}>
            {whatItDoes(suggestion)}
          </Title>
          <Text size="sm" c="dimmed">
            Suggested by {whose({ ...suggestion, mine: false })} · {writtenDate(suggestion.suggestedAt)}
          </Text>
        </div>
      </Group>
      <Blockquote p="sm" fz="sm" aria-label="Why" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {suggestion.reason}
      </Blockquote>
      <Outcome opened={opened} />
      {changedSince && (
        <Callout kind="warning" title="The entry changed after this was suggested">
          This compares it with what it says now. Approving replaces that with what was suggested.
        </Callout>
      )}
      <Compare
        now={waits || removes ? entry?.entry : undefined}
        next={input}
        names={namesOf(connections)}
        holders={{ now: { contextId: entry?.id ?? '' }, next: { suggestionId } }}
      />
      {moreHidden && (
        <Text size="sm" c="dimmed">
          It has more, for databases that you can’t query.
        </Text>
      )}
      {waits && isAdmin && entry && <AffectedCharts suggestionId={suggestionId} />}
      {failure && <Callout kind="error">{failure}</Callout>}
      {waits && (
        <Group>
          {isAdmin && (
            <>
              <Button loading={busy === 'approve'} onClick={() => void act('approve')}>
                {removes ? 'Approve and archive' : 'Approve'}
              </Button>
              {!removes && (
                <Button component={Link} to={`${suggestionPath(suggestionId)}/edit`} variant="default">
                  Edit and approve
                </Button>
              )}
              <Button variant="default" onClick={() => setDeclining(true)}>
                Decline
              </Button>
            </>
          )}
          {suggestion.mine && (
            <Button variant="subtle" color="gray" loading={busy === 'withdraw'} onClick={() => void act('withdraw')}>
              Withdraw
            </Button>
          )}
        </Group>
      )}
      {declining && (
        <DeclineDialog
          id={suggestionId}
          onClose={() => setDeclining(false)}
          onDeclined={() => void navigate('/context?show=suggestions')}
        />
      )}
    </Stack>
  );
}

/** What became of a suggestion, or what it waits for. */
function Outcome({ opened: { suggestion } }: { opened: GetSuggestionResponse }) {
  const isAdmin = useRole() === 'admin';
  const { status, decidedBy, decidedAt, decidedApp, answer, entryId } = suggestion!;
  const by = `${whose({ suggestedBy: decidedBy || 'An admin', app: decidedApp })} · ${writtenDate(decidedAt)}`;
  switch (status) {
    case SuggestionStatus.OPEN:
      return isAdmin ? null : <Callout kind="info" title="Waiting for an admin">Glint tells you when one decides.</Callout>;
    case SuggestionStatus.APPROVED:
      return (
        <Callout kind="success" title="Approved">
          {by}.{' '}
          <Anchor component={Link} to={`/context/${entryId}`} size="sm">
            See the entry
          </Anchor>
        </Callout>
      );
    case SuggestionStatus.DECLINED:
      return (
        <Callout kind="info" title="Declined">
          <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {answer}
          </Text>
          <Text size="xs" c="dimmed">
            {by}
          </Text>
        </Callout>
      );
    default:
      return <Callout kind="info" title="Withdrawn">Whoever suggested this took it back, or suggested something newer in its place.</Callout>;
  }
}

function linkOf({ where }: AffectedChart) {
  switch (where.case) {
    case 'chartId':
      return `/charts/${where.value}`;
    case 'dashboardId':
      return `/dashboards/${where.value}`;
    default:
      return `/context/${where.value ?? ''}`;
  }
}

/** The charts that would still count the old way, which Glint leaves as they are. */
function AffectedCharts({ suggestionId }: { suggestionId: string }) {
  const [found, setFound] = useState<ListAffectedChartsResponse | { failure: string } | null>(null);
  useEffect(() => {
    const finding = new AbortController();
    suggestionClient.listAffectedCharts({ id: suggestionId }, { signal: finding.signal }).then(
      setFound,
      (error: unknown) => !finding.signal.aborted && setFound({ failure: errorMessage(error) }),
    );
    return () => finding.abort();
  }, [suggestionId]);

  if (!found) {
    return null;
  }
  if ('failure' in found) {
    return <Callout kind="error" title="The charts that use it didn’t load">{found.failure}</Callout>;
  }
  const { charts, hidden } = found;
  if (charts.length + hidden === 0) {
    return null;
  }
  return (
    <Stack gap={6} role="group" aria-label="Charts with today’s condition">
      <Text size="sm" fw={600}>
        Charts with today’s condition
      </Text>
      <Text size="sm" c="dimmed">
        They keep it if you approve, so change those that should follow the new one.
      </Text>
      <List size="sm">
        {charts.map((chart, i) => (
          <List.Item key={i}>
            <Anchor component={Link} to={linkOf(chart)} size="sm">
              {chart.name || 'An untitled chart'}
            </Anchor>
            {chart.dashboard && ` on ${chart.dashboard}`}
            {chart.attachedTo ? `, attached to ${chart.attachedTo}` : chart.where.case === 'contextId' && ', a metric'}
          </List.Item>
        ))}
        {hidden > 0 && (
          <List.Item>
            {hidden === 1 ? '1 more, in a folder that you can’t open' : `${hidden} more, in folders that you can’t open`}
          </List.Item>
        )}
      </List>
    </Stack>
  );
}

function DeclineDialog({ id, onClose, onDeclined }: { id: string; onClose: () => void; onDeclined: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const decline = async () => {
    setBusy(true);
    try {
      await suggestionClient.declineSuggestion({ id, reason });
      onDeclined();
    } catch (error) {
      setFailure(errorMessage(error));
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title="Decline this suggestion?">
      <Stack>
        <Textarea
          label="Why"
          description="Whoever suggested it is told"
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
          <Button loading={busy} disabled={!reason.trim()} onClick={() => void decline()}>
            Decline
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
