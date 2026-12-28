import { Button, Group, Text } from '@mantine/core';
import { useState } from 'react';

import { contextClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';

interface Props {
  connectionId: string;
  table: string;
  condition: string;
  /** What the table's rows are called, such as documents. */
  rows?: string;
}

const count = new Intl.NumberFormat();

/** Counts how many of a table's rows a condition matches, when asked. */
export function CountRows({ rows = 'rows', ...segment }: Props) {
  const { connectionId, table, condition } = segment;
  const [busy, setBusy] = useState(false);
  const [counted, setCounted] = useState<{ of: string; text: string; failed: boolean } | null>(null);
  // A count says nothing about a condition that has changed since.
  const key = JSON.stringify([connectionId, table, condition]);
  const current = counted?.of === key ? counted : null;

  const run = async () => {
    setBusy(true);
    try {
      const { matching, total } = await contextClient.countSegment({ segment });
      setCounted({ of: key, text: `${count.format(matching)} of ${count.format(total)} ${rows} match`, failed: false });
    } catch (error) {
      setCounted({ of: key, text: errorMessage(error), failed: true });
    }
    setBusy(false);
  };

  return (
    <Group gap="sm">
      <Button
        size="xs"
        variant="default"
        loading={busy}
        disabled={!connectionId || !table || !condition.trim()}
        onClick={() => void run()}
      >
        Count {rows}
      </Button>
      <Text size="sm" c={current?.failed ? 'red' : 'dimmed'} role="status" flex={1} style={{ whiteSpace: 'pre-wrap' }}>
        {current?.text}
      </Text>
    </Group>
  );
}
