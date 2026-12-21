import type { SeriesConfig } from '../config';

const dashes = { solid: undefined, dashed: '4 2', dotted: '1 2.5' };

/**
 * A tiny picture of a series, in its colors: three bars, or a line through
 * three points. A split series shows its first three colors. It's beside the
 * series' name, which says the same, so screen readers skip it.
 */
export function SeriesSwatch({ series, colors }: { series: SeriesConfig; colors: string[] }) {
  const color = (i: number) => colors[i % colors.length] ?? colors[0];
  if (colors.length === 0) {
    return null;
  }
  return (
    <svg width={24} height={14} viewBox="0 0 24 14" aria-hidden focusable={false} data-testid="series-swatch">
      {series.type === 'bar' ? (
        [6, 10, 14].map((height, i) => (
          <rect key={i} x={1 + i * 8} y={14 - height} width={6} height={height} rx={1} fill={color(i)} />
        ))
      ) : (
        <>
          <polyline
            points="3,10 12,4 21,8"
            fill="none"
            stroke={color(0)}
            strokeWidth={series.line?.width ? Math.min(series.line.width, 3) : 2}
            strokeDasharray={dashes[series.line?.style ?? 'solid']}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {[
            [3, 10],
            [12, 4],
            [21, 8],
          ].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={2.5} fill={color(i)} />
          ))}
        </>
      )}
    </svg>
  );
}
