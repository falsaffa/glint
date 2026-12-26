import { Alert, type AlertProps } from '@mantine/core';
import type { ComponentType } from 'react';

import { ErrorIcon, InfoIcon, SuccessIcon, WarningIcon } from './icons';

export type CalloutKind = 'error' | 'warning' | 'info' | 'success';

interface Look {
  color: string;
  Icon: ComponentType<{ size?: number }>;
  /** The color of its title and icon, where Mantine's is too light to read on a light page. */
  ink?: string;
}

/** Mantine's color for text on a tint of the same color, with some black in it on a light page. */
const darker = (color: string, black: string) => {
  const ink = `var(--mantine-color-${color}-light-color)`;
  return `light-dark(color-mix(in srgb, ${ink}, black ${black}), ${ink})`;
};

const looks: Record<CalloutKind, Look> = {
  error: { color: 'red', Icon: ErrorIcon },
  warning: { color: 'yellow', Icon: WarningIcon, ink: darker('yellow', '30%') },
  info: { color: 'blue', Icon: InfoIcon },
  success: { color: 'green', Icon: SuccessIcon, ink: darker('green', '15%') },
};

interface Props extends Omit<AlertProps, 'color' | 'icon' | 'variant' | 'vars'> {
  /**
   * What it's for, which decides its color and its icon. An error is something
   * that went wrong, and a warning is something that may be wrong, or could go wrong.
   */
  kind: CalloutKind;
}

/**
 * A box on the page with something to know: an error, a warning, information, or
 * a success. Use it rather than Mantine's Alert, so that each kind always looks
 * the same. See docs/design-system/callouts.md.
 */
export function Callout({ kind, ...props }: Props) {
  const { color, Icon, ink } = looks[kind];
  return (
    <Alert
      {...props}
      color={color}
      icon={<Icon size={20} />}
      vars={() => ({ root: ink ? { '--alert-color': ink } : {} })}
    />
  );
}
