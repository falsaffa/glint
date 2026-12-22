/*
 * Color arithmetic: which text is easier to read on a background, the steps of
 * a shade, and whether colors can be seen and told apart. Configs can name colors in any CSS form, so names
 * such as "teal" are read through the browser's canvas.
 */

export type Rgb = [number, number, number];

let context: CanvasRenderingContext2D | null | undefined;

/** Reads a CSS color as red, green, and blue from 0 to 255, or null if it can't. */
export function parseColor(css: string): Rgb | null {
  const direct = parseHexOrRgb(css);
  if (direct) {
    return direct;
  }
  if (context === undefined) {
    try {
      context = document.createElement('canvas').getContext('2d');
    } catch {
      context = null;
    }
  }
  if (!context) {
    return null;
  }
  // The canvas turns any color it understands into hex or rgba().
  context.fillStyle = '#000000';
  context.fillStyle = css;
  return parseHexOrRgb(String(context.fillStyle));
}

function parseHexOrRgb(css: string): Rgb | null {
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(css.trim());
  if (hex) {
    let digits = hex[1]!;
    if (digits.length <= 4) {
      digits = [...digits].map((digit) => digit + digit).join('');
    }
    return [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16)) as Rgb;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(css.trim());
  return rgb ? ([1, 2, 3].map((at) => Math.min(255, Number(rgb[at]))) as Rgb) : null;
}

type Vector = [number, number, number];

/** Red, green, and blue as amounts of light, from 0 to 1. */
const toLinear = (color: Rgb): Vector =>
  color.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Vector;

const fromLinear = (color: Vector): Rgb =>
  color.map((c) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055))) as Rgb;

/** The relative luminance, as WCAG defines it. */
function luminance(color: Rgb): number {
  const [r, g, b] = toLinear(color);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast between two colors, as WCAG defines it: from 1 for the same, to 21 for black on white. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Black or white, whichever has more contrast on the background. */
export function readableText(background: Rgb): string {
  const light = luminance(background);
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? '#000000' : '#ffffff';
}

/** Mixes two colors: amount 0 is the first, and 1 the second. */
export function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return from.map((channel, i) => Math.round(channel + (to[i]! - channel) * amount)) as Rgb;
}

export function toCss([r, g, b]: Rgb): string {
  return `rgb(${r}, ${g}, ${b})`;
}

/** The lightest step of a shade, as a share of its color mixed into the surface. */
export const lightestShade = 0.08;

export function toHex(color: Rgb): string {
  return `#${color.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

const times = (rows: Vector[], [x, y, z]: Vector) => rows.map(([a, b, c]) => a * x + b * y + c * z) as Vector;

/*
 * OKLab, a color space where distances match how different colors look: its
 * lightness, then how green to red, then how blue to yellow. See
 * https://bottosson.github.io/posts/oklab/.
 */
function toOklab(linear: Vector): Vector {
  const cones = times(
    [
      [0.4122214708, 0.5363325363, 0.0514459929],
      [0.2119034982, 0.6806995451, 0.1073969566],
      [0.0883024619, 0.2817188376, 0.6299787005],
    ],
    linear,
  ).map(Math.cbrt) as Vector;
  return times(
    [
      [0.2104542553, 0.793617785, -0.0040720468],
      [1.9779984951, -2.428592205, 0.4505937099],
      [0.0259040371, 0.7827717662, -0.808675766],
    ],
    cones,
  );
}

function fromOklab(lab: Vector): Vector {
  const cones = times(
    [
      [1, 0.3963377774, 0.2158037573],
      [1, -0.1055613458, -0.0638541728],
      [1, -0.0894841775, -1.291485548],
    ],
    lab,
  ).map((cone) => cone ** 3) as Vector;
  return times(
    [
      [4.0767416621, -3.3077115913, 0.2309699292],
      [-1.2684380046, 2.6097574011, -0.3413193965],
      [-0.0041960863, -0.7034186147, 1.7076147010],
    ],
    cones,
  );
}

/**
 * The color itself if it has enough contrast with the background. Otherwise
 * the nearest lighter or darker one that does, with the same hue.
 */
export function withContrast(color: Rgb, background: Rgb, least: number): Rgb {
  if (contrast(color, background) >= least) {
    return color;
  }
  const darken = readableText(background) === '#000000';
  const [lightness, a, b] = toOklab(toLinear(color));
  const step = darken ? -0.004 : 0.004;
  for (let next = lightness + step; next > 0 && next < 1; next += step) {
    // The most vivid version of this lightness that a screen can show.
    for (let vivid = 1; vivid >= 0; vivid -= 0.05) {
      const linear = fromOklab([next, a * vivid, b * vivid]);
      if (linear.every((c) => c > -0.0005 && c < 1.0005)) {
        const candidate = fromLinear(linear.map((c) => Math.min(1, Math.max(0, c))) as Vector);
        if (contrast(candidate, background) >= least) {
          return candidate;
        }
        break;
      }
    }
  }
  return darken ? [0, 0, 0] : [255, 255, 255];
}

/** How colors look with red or green color blindness, by Machado, Oliveira, and Fernandes (2009). */
const colorBlindness: Vector[][] = [
  [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
];

/**
 * How different two colors look, from 0 to about 100: to most people, and to
 * people with red or green color blindness, whichever is less.
 */
export function difference(a: Rgb, b: Rgb): { typical: number; colorBlind: number } {
  const between = (see: (linear: Vector) => Vector) => {
    const [x, y] = [toOklab(see(toLinear(a))), toOklab(see(toLinear(b)))];
    return 100 * Math.hypot(...x.map((value, i) => value - y[i]!));
  };
  const clamp = (color: Vector) => color.map((c) => Math.min(1, Math.max(0, c))) as Vector;
  return {
    typical: between((linear) => linear),
    colorBlind: Math.min(...colorBlindness.map((matrix) => between((linear) => clamp(times(matrix, linear))))),
  };
}
