import { contrast, difference, parseColor } from './colors';
import { chartThemes, leastContrast, modes, themesFor, type ChartColors, type Mode } from './theme';

/** The least difference between neighbors, to most people and to people with color blindness. */
export const leastDifference = { typical: 15, colorBlind: 8 };

/**
 * What's worth knowing about an organization's colors before using them. Only
 * the colors it chose are judged, so with none there are no warnings.
 */
export function colorWarnings(colors: ChartColors): string[] {
  const themes = themesFor(colors);
  const found = new Map<string, Mode[]>();
  const warn = (message: string, mode: Mode) => found.set(message, [...(found.get(message) ?? []), mode]);

  for (const mode of modes) {
    const chosen = colors[mode] ?? colors.light;
    const { palette } = themes[mode];
    const surface = parseColor(chartThemes[mode].surface)!;
    const items = palette.map((color, i) => ({
      name: String(i + 1),
      own: chosen.palette[i] !== '',
      color: parseColor(color)!,
    }));
    const positive = { name: 'Positive', own: chosen.positive !== '', color: parseColor(themes[mode].positive)! };
    const negative = { name: 'Negative', own: chosen.negative !== '', color: parseColor(themes[mode].negative)! };
    for (const { name, own, color } of [...items, positive, negative]) {
      if (own && contrast(color, surface) < leastContrast[mode]) {
        warn(`${/\d/.test(name) ? `Color ${name}` : name} is hard to see`, mode);
      }
    }
    // Neighbors touch, in stacks and pies. Positive and negative are always compared.
    const pairs = [...items.slice(0, -1).map((item, i) => [item, items[i + 1]!] as const), [positive, negative] as const];
    for (const [a, b] of pairs) {
      if (!a.own && !b.own) {
        continue;
      }
      const names = a === positive ? 'Positive and negative' : `Colors ${a.name} and ${b.name}`;
      const { typical, colorBlind } = difference(a.color, b.color);
      if (typical < leastDifference.typical) {
        warn(`${names} look alike`, mode);
      } else if (colorBlind < leastDifference.colorBlind) {
        warn(`${names} look alike to some people with color blindness`, mode);
      }
    }
  }
  return [...found].map(([message, where]) => {
    // Nearly everyone can tell blue and orange apart.
    const advice = message.startsWith('Positive and') ? ' Blue and orange are easier to tell apart.' : '';
    return `${message}${where.length === 1 ? ` in ${where[0]} mode` : ''}.${advice}`;
  });
}
