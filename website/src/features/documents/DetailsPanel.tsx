import { Button, Drawer, Group, Stack, Text, TextInput } from '@mantine/core';
import { useState } from 'react';

import type { Period } from './documentSlice';

interface Props {
  period: Period | null;
  /** The period chosen, or null for none. Called only when it changed. */
  onPeriod: (period: Period | null) => void;
  onClose: () => void;
}

/**
 * A document's details, while it's edited: for now, its period, the days it's
 * about. A new chart's date filter starts at it.
 */
export function DetailsPanel({ period, onPeriod, onClose }: Props) {
  const [from, setFrom] = useState(period?.start ?? '');
  const [to, setTo] = useState(period && period.end !== period.start ? period.end : '');
  const backwards = from !== '' && to !== '' && to < from;
  const noStart = from === '' && to !== '';

  const done = () => {
    if (backwards || noStart) {
      return;
    }
    const next = from ? { start: from, end: to || from } : null;
    if (next?.start !== period?.start || next?.end !== period?.end) {
      onPeriod(next);
    }
    onClose();
  };

  return (
    <Drawer opened onClose={onClose} position="right" title="Details" size="sm">
      <Stack>
        <Stack gap={4}>
          <Text size="sm" fw={600}>
            Period
          </Text>
          <Text size="sm" c="dimmed">
            The days the document is about. A chart added with one date filter starts at them.
          </Text>
        </Stack>
        <TextInput
          type="date"
          label="From"
          value={from}
          error={noStart && 'Choose the first day too'}
          onChange={(event) => setFrom(event.currentTarget.value)}
        />
        <TextInput
          type="date"
          label="To"
          description="Includes this whole day. Leave it empty for one day."
          value={to}
          error={backwards && 'Choose a day after the first'}
          onChange={(event) => setTo(event.currentTarget.value)}
        />
        <Group justify="space-between">
          <Button
            variant="subtle"
            color="gray"
            disabled={from === '' && to === ''}
            onClick={() => {
              setFrom('');
              setTo('');
            }}
          >
            No period
          </Button>
          <Group gap="xs">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={done}>Done</Button>
          </Group>
        </Group>
      </Stack>
    </Drawer>
  );
}
