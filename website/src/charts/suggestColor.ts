import { contrast, difference, parseColor, toHex, type Rgb } from './colors';
import { leastDifference } from './colorWarnings';
import { chartThemes, leastContrast, modes, type ChartTheme, type Mode } from './theme';

/** Hues all the way around, in a few strengths, that can be seen in both light and dark mode. */
const candidates = Array.from({ length: 24 }, (_, i) => i * 15)
  .flatMap((hue) => [0.4, 0.55, 0.7].flatMap((lightness) => [0.45, 0.8].map((strength) => fromHsl(hue, strength, lightness))))
  .filter((color) =>
    modes.every((mode) => contrast(color, parseColor(chartThemes[mode].surface)!) >= leastContrast[mode]),
  );

function fromHsl(hue: number, saturation: number, lightness: number): Rgb {
  const reach = saturation * Math.min(lightness, 1 - lightness);
  return [0, 8, 4].map((n) => {
    const k = (n + hue / 30) % 12;
    return Math.round(255 * (lightness - reach * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  }) as Rgb;
}

/** A color to add to a palette: the one least like those already there, and clearly apart from the last. */
export function suggestColor(themes: Record<Mode, ChartTheme>): string {
  const palettes = modes.map((mode) => themes[mode].palette.map((color) => parseColor(color)!));
  const last = palettes.map((palette) => palette.at(-1)!);
  let best = { color: candidates[0]!, apart: -1 };
  for (const color of candidates) {
    const beside = last.map((neighbor) => difference(color, neighbor));
    const clear = beside.every((d) => d.typical >= leastDifference.typical && d.colorBlind >= leastDifference.colorBlind);
    const apart = clear ? Math.min(...palettes.flat().map((other) => difference(color, other).typical)) : -1;
    if (apart > best.apart) {
      best = { color, apart };
    }
  }
  return toHex(best.color);
}
