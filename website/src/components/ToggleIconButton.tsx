import { ActionIcon, Tooltip, type MantineColor, type MantineSize } from '@mantine/core';
import type { ReactNode } from 'react';

interface Props {
  /** What it turns on and off, such as "Favorite". Its tooltip, and its name for screen readers. */
  label: string;
  /** Its name for screen readers, when the label alone doesn't say what it's for, such as "Caption for Sales". */
  name?: string;
  on: boolean;
  onChange: (on: boolean) => void;
  /** Drawn with both a fill and a stroke, so it can show filled in when on, and outlined when off. */
  icon: ReactNode;
  color?: MantineColor;
  size?: MantineSize;
  /**
   * Why it can't be changed now. Giving a reason is the only way to disable a
   * toggle, so a disabled one always says why, in its tooltip.
   */
  disabledReason?: string;
}

/**
 * An icon button that's on or off: filled in when on, outlined when off. It
 * lifts on hover like any icon button. Disabled, it's set into the page instead,
 * and its tooltip says why. See docs/design-system/icon-buttons.md.
 */
export function ToggleIconButton({ label, name, on, onChange, icon, color, size, disabledReason }: Props) {
  const disabled = disabledReason !== undefined;
  return (
    <Tooltip label={disabledReason ?? label}>
      {/* Not the disabled attribute: a disabled button gets no pointer events, so its tooltip wouldn't show. */}
      <ActionIcon
        variant="subtle"
        color={color}
        size={size}
        className="glint-toggle"
        aria-label={name ?? label}
        aria-pressed={on}
        aria-disabled={disabled || undefined}
        aria-description={disabledReason}
        data-disabled={disabled || undefined}
        onClick={() => !disabled && onChange(!on)}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );
}
