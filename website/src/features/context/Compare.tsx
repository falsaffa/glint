import { Card, Code, SimpleGrid, Stack, Text } from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';

import { contextClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { ContextInput, ContextSegment } from '../../gen/glint/v1/context_pb';
import { AttachedSide } from './AttachedList';
import { sameAttachment, type Holder } from './attachments';
import { entryTypes, listed, nameOf, placeOf, sameChart, type ConnectionNames, type EntryType } from './entries';
import { MetricChart } from './MetricChart';
import { capitalized, useSegmentWords } from './useSegmentWords';

interface Props {
  /** The entry as it is. None for a new one. */
  now?: ContextInput;
  /** What it would be. None if it would be removed. */
  next?: ContextInput;
  names: ConnectionNames;
  /** Where what's attached now, and what would be, opens. */
  holders: { now: Holder; next: Holder };
}

/** What an entry says and what it would say, side by side, with only what differs. For a new one or a removal, all of it. */
export function Compare({ now, next, names, holders }: Props) {
  const both = now && next;
  const words: { label: string; of: (entry: ContextInput) => string }[] = [
    { label: 'Type', of: ({ type }) => entryTypes[type as EntryType]?.label ?? '' },
    { label: 'Name', of: ({ name }) => name },
    { label: 'Other names', of: ({ otherNames }) => otherNames.join(', ') },
    { label: 'Meaning', of: ({ meaning }) => meaning },
    { label: 'Applies', of: (entry) => placeOf(entry, names) },
    {
      label: 'Tables',
      of: ({ tables }) => listed(tables.map(({ connectionId, table }) => `${table} in ${nameOf(names, connectionId)}`)),
    },
  ];
  const connections = [
    ...new Set([now, next].flatMap((entry) => [...(entry?.segments ?? []), ...(entry?.charts ?? [])].map((s) => s.connectionId))),
  ].sort((a, b) => nameOf(names, a).localeCompare(nameOf(names, b)));

  const attached = [...new Set([now, next].flatMap((entry) => entry?.attachments.map((a) => a.id) ?? []))];
  const kept = (entry: ContextInput | undefined, other: ContextInput | undefined) =>
    entry?.attachments.filter((a) => other?.attachments.some((b) => b.id === a.id)) ?? [];
  const [before, after] = [kept(now, next), kept(next, now)];
  if (before.some((a, i) => a.id !== after[i]!.id)) {
    words.push({ label: 'Order of what’s attached', of: (entry) => entry.attachments.map((a) => a.name).join(', ') });
  }

  return (
    <Stack gap="lg">
      {words.map(({ label, of }) => {
        const [before, after] = [now && of(now), next && of(next)];
        if (both ? before === after : !(before || after)) {
          return null;
        }
        return (
          <Sides
            key={label}
            label={label}
            now={now && <Words>{before}</Words>}
            next={next && <Words>{after}</Words>}
          />
        );
      })}
      {connections.map((id) => {
        const find = (entry?: ContextInput) => ({
          segment: entry?.segments.find((s) => s.connectionId === id),
          chart: entry?.charts.find((c) => c.connectionId === id),
        });
        const [before, after] = [find(now), find(next)];
        const show = ({ segment, chart }: typeof before) =>
          segment ? (
            <Condition segment={segment} />
          ) : chart ? (
            <Stack gap="xs">
              {chart.connectionId && <MetricChart connectionId={chart.connectionId} sql={chart.query} config={chart.config} height={220} />}
              <Code block>{chart.query}</Code>
              <Text size="xs" c="dimmed">
                {chart.addsUp ? 'Its periods add up into longer ones.' : 'Its periods can’t be added up into longer ones.'}
              </Text>
            </Stack>
          ) : (
            <Words>{''}</Words>
          );
        const same =
          before.segment && after.segment
            ? before.segment.table === after.segment.table && before.segment.condition === after.segment.condition
            : before.chart && after.chart && sameChart(before.chart, after.chart);
        if (both && same) {
          return null;
        }
        return (
          <Sides
            key={id}
            label={`${after.chart || before.chart ? 'Chart' : 'Condition'} in ${nameOf(names, id)}`}
            now={now && show(before)}
            next={next && show(after)}
          />
        );
      })}
      {attached.map((id) => {
        const [before, after] = [now, next].map((entry) => entry?.attachments.find((a) => a.id === id));
        if (before && after && sameAttachment(before, after)) {
          return null;
        }
        const changed = before !== undefined && after !== undefined && before.outline?.fingerprint !== after.outline?.fingerprint;
        const show = (attachment: typeof before, holder: Holder) =>
          attachment ? <AttachedSide attachment={attachment} holder={holder} changed={changed} /> : <Words>{''}</Words>;
        return (
          <Sides
            key={id}
            label={`Attached: ${(after ?? before)!.name}`}
            now={now && show(before, holders.now)}
            next={next && show(after, holders.next)}
          />
        );
      })}
    </Stack>
  );
}

const Words = ({ children }: { children: string | undefined }) => (
  <Text size="sm" c={children ? undefined : 'dimmed'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    {children || 'None'}
  </Text>
);

/** One thing before and after, or on its own if there's only one of them. */
function Sides({ label, now, next }: { label: string; now: ReactNode; next: ReactNode }) {
  const sides = [
    { name: 'Now', what: now },
    { name: 'Suggested', what: next },
  ].filter(({ what }) => what);
  return (
    <Stack gap={6} role="group" aria-label={label}>
      <Text size="sm" fw={600}>
        {label}
      </Text>
      {sides.length === 1 ? (
        sides[0]!.what
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          {sides.map(({ name, what }) => (
            <Card key={name} withBorder p="sm" role="group" aria-label={name}>
              <Text size="xs" c="dimmed" mb={4}>
                {name}
              </Text>
              {what}
            </Card>
          ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}

const count = new Intl.NumberFormat();

/** A segment's condition, and how many rows it matches as soon as it's shown. */
function Condition({ segment }: { segment: ContextSegment }) {
  const { connectionId, table, condition } = segment;
  const words = useSegmentWords(connectionId);
  const [counted, setCounted] = useState<{ text: string; failed: boolean } | null>(null);

  useEffect(() => {
    if (!connectionId) {
      return;
    }
    const counting = new AbortController();
    contextClient.countSegment({ segment: { connectionId, table, condition } }, { signal: counting.signal }).then(
      ({ matching, total }) =>
        setCounted({ text: `${count.format(matching)} of ${count.format(total)} ${words.rows} match`, failed: false }),
      (error: unknown) => !counting.signal.aborted && setCounted({ text: errorMessage(error), failed: true }),
    );
    return () => counting.abort();
  }, [connectionId, table, condition, words.rows]);

  return (
    <Stack gap="xs">
      <Text size="sm">
        {capitalized(words.rows)} of <Code>{table}</Code> {words.joins}
      </Text>
      <Code block>{condition}</Code>
      {connectionId && (
        <Text size="sm" fw={500} c={counted?.failed ? 'red' : undefined} role="status" style={{ whiteSpace: 'pre-wrap' }}>
          {counted?.text ?? `Counting ${words.rows}…`}
        </Text>
      )}
    </Stack>
  );
}
