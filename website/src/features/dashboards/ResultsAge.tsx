import { Stack, Text, Tooltip } from '@mantine/core';
import { useEffect, useState } from 'react';

import { useAppSelector } from '../../store';
import type { Dashboard } from './dashboardSlice';
import { age, duration, moment } from './keeping';

/** How old a dashboard's results are: the oldest of its charts', since others may have run since. */
export function ResultsAge({ dashboard }: { dashboard: Dashboard }) {
  const runs = useAppSelector((s) => s.dashboard.runs);
  const shown = dashboard.charts.map(({ id }) => runs[id]);
  const times = shown.flatMap((run) => (run?.kind === 'result' && run.ranAt ? [run.ranAt] : []));
  // While some are still coming, it isn't known yet.
  if (times.length === 0 || shown.some((run) => run?.kind === 'waiting' || run?.kind === 'running')) {
    return null;
  }
  const [oldest, newest] = [Math.min(...times), Math.max(...times)];
  // Results that just came start the clock again.
  return (
    <Age
      key={`${oldest} ${newest}`}
      oldest={oldest}
      newest={newest}
      minutes={dashboard.cacheMinutes ?? dashboard.defaultCacheMinutes}
    />
  );
}

function Age({ oldest, newest, minutes }: { oldest: number; newest: number; minutes: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const [from, to] = [moment(oldest, now), moment(newest, now)];
  return (
    <Tooltip
      multiline
      maw={320}
      events={{ hover: true, focus: true, touch: true }}
      label={
        <Stack gap={2}>
          <span>
            {from === to ? `Read from the database at ${from}.` : `Read from the database between ${from} and ${to}.`}
          </span>
          <span>
            {minutes === 0 ? 'This dashboard doesn’t keep results.' : `Results are kept for ${duration(minutes)}.`} Refresh
            gets the latest.
          </span>
        </Stack>
      }
    >
      <Text size="xs" c="dimmed" tabIndex={0} style={{ whiteSpace: 'nowrap' }}>
        Results from {age(oldest, now)}
      </Text>
    </Tooltip>
  );
}
