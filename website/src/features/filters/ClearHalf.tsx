import { Button, CloseIcon, Tooltip } from '@mantine/core';

/**
 * The clear half of a filter's button, joined to it in a Button.Group so the
 * two lift as one: see docs/design-system/lift.md.
 */
export function ClearHalf({ tooltip, label, onClear }: { tooltip: string; label: string; onClear: () => void }) {
  return (
    <Tooltip label={tooltip}>
      <Button size="xs" variant="light" px={8} aria-label={label} onClick={onClear}>
        <CloseIcon size="12" />
      </Button>
    </Tooltip>
  );
}
