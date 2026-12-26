import { Box, Group, Text, type LoaderProps, type MantineLoaderComponent } from '@mantine/core';

/*
 * Glint's mark and its loader: see docs/design-system/brand.md. The page that
 * draws charts in AI apps uses the loader too, so nothing here may load a file.
 */

/** The four-pointed star, 40 wide, around 0,0. */
const star = 'M0-20C2.2-7.6 7.6-2.2 20 0C7.6 2.2 2.2 7.6 0 20C-2.2 7.6-7.6 2.2-20 0C-7.6-2.2-2.2-7.6 0-20Z';

/** Glint's mark: a glint of light, a four-pointed star, on its own color. The same as public/favicon.svg. */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden style={{ flexShrink: 0 }}>
      <rect width={64} height={64} rx={16} fill="#8855e4" />
      <path transform="translate(32 32)" fill="#fff" d={star} />
    </svg>
  );
}

/** The mark with Glint's name, which is always text on the page, never part of a picture. Small in the header, where it sits in a pill. */
export function Brand({ small = false }: { small?: boolean }) {
  return (
    <Group gap={8} wrap="nowrap">
      <Mark size={small ? 20 : 24} />
      <Text component="span" className="glint-brand-name" fw={650} fz={small ? 'md' : 'lg'} style={{ letterSpacing: '-0.011em' }}>
        Glint
      </Text>
    </Group>
  );
}

/** How long light takes to pass over the dots, in seconds. Also in brand.css. */
const pass = 1.8;

interface Drawing {
  star: string;
  /** From the left dot to the right. */
  columns: number[];
  rows: { y: number; r: number; opacity: number }[];
  /** How much later light reaches each dot than the one before it, in seconds. */
  step: number;
}

/** As Glint's brand has it. */
const full: Drawing = {
  star: 'translate(60 30)',
  columns: [12, 24, 36, 48, 60, 72, 84, 96, 108],
  rows: [
    { y: 66, r: 1.7, opacity: 0.45 },
    { y: 77, r: 2.2, opacity: 0.72 },
    { y: 88, r: 2.7, opacity: 0.99 },
  ],
  step: 0.09,
};

/** For where the full one's dots would be less than a pixel wide: one wave of fewer, larger dots. */
const small: Drawing = {
  star: 'translate(60 36) scale(1.45)',
  columns: [12, 36, 60, 84, 108],
  rows: [{ y: 88, r: 7, opacity: 1 }],
  step: 0.18,
};

/** Whether a loader is under 30 pixels high. One in a button or an icon button gives its size as a calculation, and always is. */
function isSmall(size: LoaderProps['size']) {
  if (typeof size === 'number') {
    return size < 30;
  }
  return size !== undefined && !['md', 'lg', 'xl'].includes(size);
}

const smallClass = 'glint-loader-small';

/**
 * The classes the theme gives each Loader. Mantine doesn't pass its size and
 * color on to what draws it, so they say which drawing it needs, and whether
 * it has a color of its own.
 */
export function loaderClasses({ size, color }: LoaderProps) {
  return [isSmall(size) && smallClass, color && 'glint-loader-tinted'].filter(Boolean).join(' ');
}

/**
 * What every Mantine Loader draws, through the theme: a star over a wave of
 * dots that light passes along. Use Mantine's Loader, never this.
 *
 * With a label it's announced, and without one it's hidden, as in a button,
 * whose own text says what it's doing.
 */
export const BrandLoader: MantineLoaderComponent = ({ className = '', ...others }) => {
  const drawing = className.split(' ').includes(smallClass) ? small : full;
  return (
    <Box
      component="svg"
      viewBox="0 0 120 100"
      className={`glint-loader ${className}`}
      {...(others['aria-label'] ? { role: 'progressbar' } : { 'aria-hidden': true })}
      {...others}
    >
      {drawing.rows.map(({ y, r, opacity }) =>
        drawing.columns.map((x, i) => (
          <circle
            key={`${x} ${y}`}
            className="glint-loader-dot"
            cx={x}
            cy={y}
            r={r}
            opacity={opacity}
            // Before now, so that it starts partway through rather than all at once.
            style={{ animationDelay: `${(i * drawing.step - pass).toFixed(2)}s` }}
          />
        )),
      )}
      <g transform={drawing.star}>
        <path className="glint-loader-star" d={star} />
      </g>
    </Box>
  );
};
