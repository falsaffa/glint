import { Loader, type MantineColorsTuple, type MantineThemeOverride } from '@mantine/core';

import { BrandLoader, loaderClasses } from './brand';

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

/**
 * Glint's color, type, and loader, without its rules for other components, which
 * theme.ts adds. The page that draws charts in AI apps, in src/mcp, uses only this.
 */
export const baseTheme = {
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
  components: {
    // Also what Mantine shows in a button or an input that's loading. See docs/design-system/brand.md.
    Loader: Loader.extend({
      defaultProps: { loaders: { ...Loader.defaultLoaders, glint: BrandLoader }, type: 'glint' },
      classNames: (_theme, props) => ({ root: loaderClasses(props) }),
    }),
  },
} satisfies MantineThemeOverride;
