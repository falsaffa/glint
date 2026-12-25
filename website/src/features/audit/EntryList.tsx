import { AccordionChevron, Badge, Text, Title, UnstyledButton } from '@mantine/core';
import { useId, useState } from 'react';

import type { AuditEvent } from '../../gen/glint/v1/audit_pb';
import { EntryDetails } from './EntryDetails';
import { dayName, days, timeOf, type Line } from './lines';
import { actorName, outcomes, queriesSentence, queryWithin, sentence } from './wording';

/** The entries, newest first, by day. Each opens to show more about it. */
export function EntryList({ events, now }: { events: AuditEvent[]; now: number }) {
  return days(events).map(({ start, lines }) => (
    <section key={start}>
      <Title order={3} size="sm" className="glint-audit-day">
        {dayName(start, now)}
      </Title>
      <ul className="glint-audit" aria-label={dayName(start, now)}>
        {lines.map((line) => (
          <EntryLine key={line.id} line={line} />
        ))}
      </ul>
    </section>
  ));
}

/** within is for a query listed under the line that says who ran it, and for what. */
function EntryLine({ line: { events }, within = false }: { line: Line; within?: boolean }) {
  const [open, setOpen] = useState(false);
  const details = useId();
  const [first] = events;
  if (!first) {
    return null;
  }
  const one = events.length === 1;
  const { says, note } = within ? queryWithin(first) : one ? sentence(first) : { says: queriesSentence(events), note: '' };
  // One that didn't work shows on the line for all of them.
  const ended = events.map(({ query }) => query && outcomes[query.outcome]).find(Boolean);
  const at = new Date(timeOf(first));
  return (
    <li>
      <UnstyledButton
        className="glint-audit-entry"
        aria-expanded={open}
        aria-controls={open ? details : undefined}
        onClick={() => setOpen(!open)}
      >
        <Text component="time" size="xs" c="dimmed" className="glint-audit-time" dateTime={at.toISOString()}>
          {at.toLocaleTimeString(undefined, { timeStyle: 'short' })}
        </Text>
        <Text component="span" size="sm" className="glint-audit-says">
          {!within && (
            <>
              <Text span inherit fw={500}>
                {actorName(first)}
              </Text>{' '}
            </>
          )}
          {says}
          {note && (
            <Text span size="xs" c="dimmed" ml={8}>
              {note}
            </Text>
          )}
        </Text>
        {ended && (
          <Badge size="sm" variant="light" color={ended.color}>
            {ended.label}
          </Badge>
        )}
        {first.app && !within && (
          <Badge size="sm" variant="default" tt="none">
            {first.app}, with MCP
          </Badge>
        )}
        <AccordionChevron className="glint-audit-chevron" />
      </UnstyledButton>
      {open && (
        <div id={details}>
          {one ? (
            <EntryDetails event={first} />
          ) : (
            <ul className="glint-audit glint-audit-inner" aria-label="Queries">
              {events.map((event) => (
                <EntryLine key={event.id} line={{ id: event.id, events: [event] }} within />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}
