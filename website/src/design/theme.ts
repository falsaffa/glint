import {
  ActionIcon,
  Button,
  Combobox,
  createTheme,
  HoverCard,
  Menu,
  Modal,
  NavLink,
  Popover,
  RadioCard,
} from '@mantine/core';

/**
 * Glint's Mantine theme. See docs/design-system/ for the reasoning behind it.
 * Lift, in lift.css, comes from here: what has a surface of its own lifts when
 * it's about to be used, and what floats over the page sits at the floating level.
 */

/** Variants with no surface at rest. They gain a background on hover, as Mantine has it, but don't lift. */
const flat = new Set(['subtle', 'transparent']);
const lifts = (variant: string | undefined) => (flat.has(variant ?? 'filled') ? undefined : 'glint-lift');

export const theme = createTheme({
  shadows: {
    xs: 'var(--glint-shadow-lifted)',
    sm: 'var(--glint-shadow-lifted)',
    md: 'var(--glint-shadow-floating)',
    lg: 'var(--glint-shadow-floating)',
    xl: 'var(--glint-shadow-floating)',
  },
  components: {
    Button: Button.extend({
      classNames: (_theme, props) => ({ root: lifts(props.variant) }),
    }),
    ActionIcon: ActionIcon.extend({
      classNames: (_theme, props) => ({ root: lifts(props.variant) }),
    }),
    RadioCard: RadioCard.extend({ classNames: { card: 'glint-lift glint-card' } }),
    // A folder in a tree, or any item in a list of links: it lifts, with rounded corners, like a row.
    NavLink: NavLink.extend({
      classNames: { root: 'glint-lift' },
      styles: { root: { borderRadius: 'var(--glint-radius-item)' } },
    }),
    // Already off the page: only their shadow says so.
    Menu: Menu.extend({ classNames: { dropdown: 'glint-floating' } }),
    Popover: Popover.extend({ classNames: { dropdown: 'glint-floating' } }),
    HoverCard: HoverCard.extend({ classNames: { dropdown: 'glint-floating' } }),
    Combobox: Combobox.extend({ classNames: { dropdown: 'glint-floating' } }),
    Modal: Modal.extend({ classNames: { content: 'glint-floating' } }),
  },
});
