import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Anchor, Code, Loader, Stack, Text } from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { auditClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { Callout } from '../../components/Callout';
import { AuditOutcome, type AuditEvent, type AuditQuery, type GetAuditEventResponse } from '../../gen/glint/v1/audit_pb';
import { moment } from '../dashboards/keeping';
import { choiceFromProto, describeChoice } from '../filters/value';
import { browserName } from './browser';
import { timeOf } from './lines';
import { actorName, pathOf } from './wording';

const took = (ms: bigint | undefined) =>
  ms === undefined ? '' : ms < 1000n ? `${ms} ms` : `${(Number(ms) / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;

/** Says how a query ended. */
function ending({ outcome, errorCode, rows, durationMs, keptFrom }: AuditQuery): string {
  const time = took(durationMs);
  const kept = keptFrom && timestampMs(keptFrom);
  switch (outcome) {
    case AuditOutcome.WORKED:
      return `${(rows ?? 0).toLocaleString()} ${rows === 1 ? 'row' : 'rows'}${kept ? `, already read from the database at ${moment(kept, Date.now())}` : time && ` in ${time}`}`;
    case AuditOutcome.FAILED:
      return `Failed${time && ` after ${time}`}${errorCode && `, with the database’s error code ${errorCode}`}`;
    case AuditOutcome.CANCELLED:
      return `Cancelled${time && ` after ${time}`}`;
    case AuditOutcome.REFUSED:
      return 'It never ran, since they can’t query this connection';
    default:
      return 'It’s still running, or Glint stopped while it was';
  }
}

/** More about an entry: what changed, where it came from, and a query's SQL. */
export function EntryDetails({ event }: { event: AuditEvent }) {
  const [full, setFull] = useState<GetAuditEventResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loading = new AbortController();
    auditClient.getAuditEvent({ id: event.id }, { signal: loading.signal }).then(setFull, (failure: unknown) => {
      if (!loading.signal.aborted) {
        setError(errorMessage(failure));
      }
    });
    return () => loading.abort();
  }, [event.id]);

  const { actor, app, ip, browser, changes, query } = event;
  const facts: [string, ReactNode][] = [];
  changes.forEach(({ what, before, after }) =>
    facts.push([
      what,
      <>
        {before && (
          <Text component="del" inherit c="dimmed">
            {before}
          </Text>
        )}
        {before && after && ' → '}
        {after}
      </>,
    ]),
  );
  if (query) {
    facts.push(['Result', ending(query)]);
  }
  facts.push(['Time', new Date(timeOf(event)).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'long' })]);
  if (actor?.email) {
    facts.push(['Who', actor.email === actorName(event) ? actor.email : `${actorName(event)}, ${actor.email}`]);
  }
  if (app) {
    facts.push(['Through', `${app}, with MCP`]);
  }
  if (ip) {
    facts.push(['IP address', ip]);
  }
  if (browser) {
    // An AI app describes itself where a browser would.
    facts.push([app ? 'App' : 'Browser', <span title={browser}>{browserName(browser)}</span>]);
  }

  const detailed = full?.event?.query;
  detailed?.filters.forEach(({ name, targets, value }) => {
    const choice = choiceFromProto(value);
    facts.push([name || targets.join(', '), choice ? describeChoice(choice) : 'A value this page doesn’t know']);
  });
  const links = [
    full?.canOpen ? event.target : undefined,
    full?.canOpenQueryFor ? query?.for : undefined,
  ].flatMap((target) => {
    const path = pathOf(target);
    return path && target ? [{ path, name: target.name }] : [];
  });

  return (
    <Stack gap="xs" className="glint-audit-details">
      <dl className="glint-audit-facts">
        {facts.map(([name, value], i) => (
          <div key={i}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {error && <Callout kind="error">{error}</Callout>}
      {query && !full && !error && <Loader size="xs" aria-label="Loading the query" />}
      {detailed && (
        <Code block className="glint-audit-sql" tabIndex={0} aria-label="SQL">
          {detailed.query}
        </Code>
      )}
      {links.map(({ path, name }) => (
        <Anchor key={path} component={Link} to={path} size="sm">
          Open {name}
        </Anchor>
      ))}
    </Stack>
  );
}
