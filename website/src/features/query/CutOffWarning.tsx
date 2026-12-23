import { Group, Text, Tooltip } from '@mantine/core';

import { WarningIcon } from '../../components/icons';

/** Says that a query returned more rows than Glint loads. Pointing at it says how to see the others. */
export function CutOffWarning({ rows }: { rows: number }) {
  const loaded = rows.toLocaleString();
  const first = rows === 1 ? 'first row' : `first ${loaded} rows`;
  return (
    <Tooltip
      label={`Glint only loads the ${first} of this result. To see the others, narrow it down with WHERE, or page through it with ORDER BY, LIMIT, and OFFSET.`}
      multiline
      w={300}
      position="top-start"
      events={{ hover: true, focus: true, touch: true }}
    >
      {/* Focusable, so the keyboard can reach the explanation too. */}
      <Group gap={6} wrap="nowrap" tabIndex={0}>
        <WarningIcon size={18} color="var(--mantine-color-yellow-filled)" />
        <Text size="sm" c="dimmed">
          More than {loaded} {rows === 1 ? 'row' : 'rows'} returned
        </Text>
      </Group>
    </Tooltip>
  );
}
