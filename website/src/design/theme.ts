import {
  ActionIcon,
  Button,
  ButtonGroup,
  Combobox,
  createTheme,
  getThemeColor,
  HoverCard,
  Menu,
  Modal,
  NavLink,
  Popover,
  RadioCard,
  Table,
  Title,
  type CSSVariablesResolver,
  type MantineColorsTuple,
} from '@mantine/core';
import type { CSSProperties } from 'react';

/**
 * Glint's Mantine theme. See docs/design-system/ for the reasoning behind it.
 * Lift, in lift.css, comes from here: what has a surface of its own lifts when
 * it's about to be used, and what floats over the page sits at the floating level.
 */

/**
 * Glint's primary color: a violet, between Mantine's violet and grape. It's the
 * color of what Glint itself does, such as links, the main button, and what's
 * chosen, and the first color of every chart, in charts/theme.ts. See
 * docs/design-system/color.md.
 */
const glint: MantineColorsTuple = [
  '#f4effe',
  '#e6dbfc',
  '#cbb5f6',
  '#ae8cf0',
  '#9669ea',
  '#8754e7',
  '#7a45e0',
  '#6936c7',
  '#5c2db0',
  '#4c2394',
];

/** Inter, served with the app, then the system's own. See docs/design-system/type.md. */
const sans = "'Inter Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Variants with no surface at rest. They gain a background on hover, as Mantine has it, but don't lift. */
const flat = new Set(['subtle', 'transparent']);
const lifts = (variant: string | undefined) => (flat.has(variant ?? 'filled') ? undefined : 'glint-lift');

export const theme = createTheme({
  colors: { glint },
  primaryColor: 'glint',
  primaryShade: { light: 6, dark: 5 },
  fontFamily: sans,
  headings: {
    fontFamily: sans,
    fontWeight: '650',
    sizes: {
      h1: { fontSize: '1.75rem', lineHeight: '1.25' },
      h2: { fontSize: '1.375rem', lineHeight: '1.3' },
      h3: { fontSize: '1.125rem', lineHeight: '1.35' },
      h4: { fontSize: '1rem', lineHeight: '1.4' },
      h5: { fontSize: '0.875rem', lineHeight: '1.45' },
      h6: { fontSize: '0.75rem', lineHeight: '1.5' },
    },
  },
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
    // Buttons joined into one, such as a filter and its clear button, lift as one: see docs/design-system/lift.md.
    ButtonGroup: ButtonGroup.extend({ classNames: { group: 'glint-lift glint-split' } }),
    // Icon buttons follow their own rule, whatever their variant: see docs/design-system/icon-buttons.md.
    ActionIcon: ActionIcon.extend({
      classNames: { root: 'glint-lift glint-icon' },
      // A quiet icon's hover is a soft, neutral background, not a tint of its color: color is for the icon alone.
      vars: (_theme, props) =>
        flat.has(props.variant ?? 'filled')
          ? { root: { '--ai-hover': 'var(--glint-icon-hover)' } as Record<string, string> }
          : { root: {} },
      styles: (theme, props) => ({
        root: {
          '--glint-icon-color': getThemeColor(props.color ?? theme.primaryColor, theme),
          // A gray icon is drawn in the text's color, which is clearer than gray on either page.
          ...(props.color === 'gray' && { '--glint-icon-ink': 'var(--mantine-color-text)' }),
        } as CSSProperties,
      }),
    }),
    // Headings are a little tighter, as Inter is drawn for text and looks loose when large.
    Title: Title.extend({ styles: { root: { letterSpacing: '-0.011em' } } }),
    // Figures line up in columns.
    Table: Table.extend({ styles: { table: { fontVariantNumeric: 'tabular-nums' } } }),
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

/**
 * Links on a dark page are a step lighter than Mantine's choice, which is too
 * dark against it to read at small sizes. Pass this to MantineProvider.
 */
export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {},
  dark: { '--mantine-color-anchor': 'var(--mantine-color-glint-3)' },
});
