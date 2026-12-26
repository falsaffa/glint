import { ActionIcon, Tooltip } from '@mantine/core';
import type { ComponentType } from 'react';

interface Props {
  /** What it does, such as "Refresh". Its tooltip, and its name for screen readers. */
  label: string;
  icon: ComponentType<{ size?: number }>;
  onClick: () => void;
  /** The page's main action, drawn as a solid square of Glint's color. */
  primary?: boolean;
  /** There's nothing for it to do. If that needs explaining, give `disabledReason` instead. */
  disabled?: boolean;
  /** Why it can't be used now, which disables it and takes the label's place in its tooltip. */
  disabledReason?: string;
  /** The key that does the same, such as "E". */
  shortcut?: string;
}

/**
 * An icon button at the top of a page, for what's done to the whole page. Its
 * tooltip says what the icon means, from the keyboard too. See
 * docs/design-system/icon-buttons.md.
 */
export function HeaderIconButton({ label, icon: Icon, onClick, primary, disabled, disabledReason, shortcut }: Props) {
  const blocked = disabledReason !== undefined;
  return (
    <Tooltip
      label={disabledReason ?? (shortcut && !blocked ? `${label} (${shortcut})` : label)}
      events={{ hover: true, focus: true, touch: false }}
      disabled={disabled}
    >
      {/* With a reason, not the disabled attribute: a disabled button gets no pointer events, so its tooltip wouldn't show. */}
      <ActionIcon
        variant={primary ? 'filled' : 'subtle'}
        color={primary ? undefined : 'gray'}
        size="lg"
        aria-label={label}
        disabled={disabled}
        // The browser's own tooltip still shows on a disabled button.
        title={disabled ? label : undefined}
        aria-disabled={blocked || undefined}
        aria-description={disabledReason}
        aria-keyshortcuts={blocked ? undefined : shortcut}
        data-disabled={disabled || blocked || undefined}
        onClick={() => !blocked && onClick()}
      >
        <Icon size={18} />
      </ActionIcon>
    </Tooltip>
  );
}
