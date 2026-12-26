import { Button, Stack, Text } from '@mantine/core';
import { createContext, use } from 'react';

import { useAppDispatch, useAppSelector } from '../../store';
import { fixedDates, localToday } from '../filters/fixedDates';
import { describeTime } from '../filters/time';
import { filterValueChanged } from '../query/querySlice';
import { allChartsOf, fixedInWords, valuesThatFit, type DocumentChart } from './documentSlice';
import { Callout } from '../../components/Callout';

/** The chart in the editor, where the store doesn't say, as in a context entry's copy of a document, and what takes it. */
export const NotedChart = createContext<{ chart: DocumentChart; action: string } | null>(null);

/**
 * Under the filter bar of a document's chart, while the document is written:
 * what Done would drop, and an offer to fix a relative date. onChange runs the
 * chart again.
 */
export function ValueNotes({ onChange }: { onChange: () => void }) {
  const noted = use(NotedChart);
  const opened = useAppSelector((s) => {
    const { editing } = s.query;
    const { draft } = s.document;
    const ours = editing?.owner.kind === 'document' && draft?.id === editing.owner.id;
    return (ours && allChartsOf(draft).find((c) => c.id === editing.chartId)) || null;
  });
  const chart = noted?.chart ?? opened;
  return (
    <>
      {chart && <LostValues chart={chart} action={noted?.action ?? 'Done'} />}
      <RelativeDates onChange={onChange} />
    </>
  );
}

/**
 * For each date filter given a relative period in a document's chart, such as
 * "Last 30 days", that it moves as time passes, and an offer to fix it to the
 * days it covers today. A document is usually about a fixed time.
 */
function RelativeDates({ onChange }: { onChange: () => void }) {
  const dispatch = useAppDispatch();
  const list = useAppSelector((s) => s.query.filters.list);
  const values = useAppSelector((s) => s.query.filters.values);
  const today = localToday();
  const moving = list.flatMap((filter) => {
    const value = values[filter.id];
    const fixed = value?.kind === 'date' ? fixedDates(value.time, today) : null;
    return value?.kind === 'date' && fixed ? [{ filter, time: value.time, fixed }] : [];
  });
  if (moving.length === 0) {
    return null;
  }
  return (
    <Stack gap="xs">
      {moving.map(({ filter, time, fixed }) => {
        const name = filter.name.trim() || 'Untitled filter';
        return (
          <Callout key={filter.id} kind="info" py="xs" aria-label={`${name} moves`}>
            <Stack gap={6} align="flex-start">
              <Text size="sm">
                {name}: {describeTime(time)} moves as time passes, so the document will show other days later.
              </Text>
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  dispatch(filterValueChanged({ id: filter.id, value: { kind: 'date', time: fixed } }));
                  onChange();
                }}
              >
                {/* "On Dec 25, 2026" reads as a date alone here. */}
                Use {describeTime(fixed).replace(/^On /, '')} instead
              </Button>
            </Stack>
          </Callout>
        );
      })}
    </Stack>
  );
}

/**
 * The values the document keeps for the chart whose filters are gone from the
 * editor, such as after changing the SQL, so that Done drops them. Said before
 * Done, so that nothing the document says goes without warning.
 */
function LostValues({ chart, action }: { chart: DocumentChart; action: string }) {
  const list = useAppSelector((s) => s.query.filters.list);
  // Done keeps only the values that fit the filters as they are now.
  const kept = valuesThatFit(chart.fixedValues, list);
  const lost = chart.fixedValues.filter((v) => !kept.includes(v));
  if (lost.length === 0) {
    return null;
  }
  const words = fixedInWords({ filters: chart.filters, fixedValues: lost });
  return (
    <Callout kind="warning" py="xs" aria-label="Values that go">
      <Text size="sm">
        The chart doesn’t have {lost.length === 1 ? 'the filter' : 'the filters'} for {words} any more, so {action === 'Done' ? action : `“${action}”`} takes{' '}
        {lost.length === 1 ? 'that value' : 'those values'} out of the document.
      </Text>
    </Callout>
  );
}
