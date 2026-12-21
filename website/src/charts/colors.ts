/*
 * Color arithmetic for tables: which text is easier to read on a background,
 * and the steps of a shade. Configs can name colors in any CSS form, so names
 * such as "teal" are read through the browser's canvas.
 */

type Rgb = [number, number, number];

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

/** The relative luminance, as WCAG defines it. */
function luminance([r, g, b]: Rgb): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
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
