import type { ReactNode } from 'react';

/*
 * Small pictures of each type of chart, for choosing one. They're drawn in the
 * colors given, which come from the chart theme, so they follow light and dark
 * mode. The type's name is always beside them, so screen readers skip them.
 */

export interface PictureColors {
  /** The first few chart colors, in order. */
  palette: string[];
  /** For axes, grid lines, and table lines. */
  line: string;
  /** For text-like marks, such as a table's cells. */
  muted: string;
}

export type PictureType =
  | 'series'
  | 'number'
  | 'pie'
  | 'treemap'
  | 'scatter'
  | 'distribution'
  | 'funnel'
  | 'ab-test'
  | 'matrix'
  | 'table';

interface Props {
  type: PictureType;
  colors: PictureColors;
  width?: number;
}

export function ChartPicture({ type, colors, width = 96 }: Props) {
  return (
    <svg
      width={width}
      height={(width * 2) / 3}
      viewBox="0 0 96 64"
      aria-hidden
      focusable={false}
      data-testid={`picture-${type}`}
    >
      {pictures[type](colors)}
    </svg>
  );
}

const pictures: Record<PictureType, (colors: PictureColors) => ReactNode> = {
  series: ({ palette, line }) => (
    <>
      <path d="M8 56h80" stroke={line} strokeWidth={1.5} />
      {[22, 34, 28, 44, 38].map((height, i) => (
        <rect key={i} x={13 + i * 15} y={56 - height} width={9} height={height} rx={1.5} fill={palette[0]} />
      ))}
      <polyline
        points="17.5,30 32.5,22 47.5,26 62.5,12 77.5,16"
        fill="none"
        stroke={palette[1]}
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  number: ({ palette, muted }) => (
    <>
      <rect x={14} y={10} width={28} height={4} rx={2} fill={muted} />
      <text
        x={12}
        y={42}
        fill={palette[0]}
        fontSize={28}
        fontWeight={700}
        fontFamily="'Inter Variable', sans-serif"
        letterSpacing={-1}
      >
        1,240
      </text>
      <path d="M14 55l4-6 4 6z" fill={palette[0]} />
      <rect x={26} y={50} width={36} height={4} rx={2} fill={muted} />
    </>
  ),
  pie: ({ palette }) => (
    <>
      <path d="M48 32V6a26 26 0 0 1 24.7 34z" fill={palette[0]} />
      <path d="M48 32l24.7 8A26 26 0 0 1 30 50.8z" fill={palette[1]} />
      <path d="M48 32L30 50.8A26 26 0 0 1 48 6z" fill={palette[2]} />
    </>
  ),
  treemap: ({ palette }) => (
    <>
      {[
        [8, 6, 42, 30, 0],
        [8, 38, 24, 20, 0],
        [34, 38, 16, 20, 0],
        [53, 6, 35, 18, 1],
        [53, 26, 20, 11, 1],
        [75, 26, 13, 11, 1],
        [53, 40, 22, 18, 2],
        [77, 40, 11, 18, 2],
      ].map(([x, y, width, height, color], i) => (
        <rect key={i} x={x} y={y} width={width} height={height} rx={1.5} fill={palette[color!]} />
      ))}
    </>
  ),
  scatter: ({ palette, line }) => (
    <>
      <path d="M10 8v48h78" fill="none" stroke={line} strokeWidth={1.5} />
      {[
        [20, 46, 0, 3],
        [28, 40, 0, 4],
        [34, 43, 1, 3],
        [42, 32, 0, 5],
        [50, 34, 1, 3.5],
        [56, 24, 0, 4],
        [64, 27, 1, 3],
        [70, 16, 0, 4.5],
        [78, 19, 1, 3.5],
        [46, 44, 1, 3],
      ].map(([x, y, color, r], i) => (
        <circle key={i} cx={x} cy={y} r={r} fill={palette[color!]} fillOpacity={0.85} />
      ))}
    </>
  ),
  distribution: ({ palette, line }) => (
    <>
      <path d="M8 56h80" stroke={line} strokeWidth={1.5} />
      {[8, 22, 38, 46, 36, 24, 15, 9, 5].map((height, i) => (
        <rect key={i} x={11 + i * 8.3} y={56 - height} width={7.3} height={height} rx={1} fill={palette[0]} />
      ))}
    </>
  ),
  funnel: ({ palette }) => (
    <>
      {[
        [8, 88],
        [18, 78],
        [28, 68],
        [38, 58],
      ].map(([left, right], i) => (
        <path
          key={i}
          d={`M${left} ${6 + i * 14}h${right! - left!}l-5 12h${-(right! - left! - 10)}z`}
          fill={palette[0]}
          fillOpacity={1 - i * 0.18}
        />
      ))}
    </>
  ),
  'ab-test': ({ palette, line }) => (
    <>
      <path d="M8 56h80" stroke={line} strokeWidth={1.5} />
      {[
        [14, 40, 42],
        [42, 26, 31],
        [70, 14, 24],
      ].map(([x, control, variant]) => (
        <g key={x}>
          <rect x={x} y={56 - control!} width={9} height={control} rx={1.5} fill={line} />
          <rect x={x! + 10.5} y={56 - variant!} width={9} height={variant} rx={1.5} fill={palette[0]} />
        </g>
      ))}
      <path
        d="M79.5 22l4 4 8-9"
        fill="none"
        stroke={palette[5]}
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  matrix: ({ palette, line }) => (
    <>
      {[0, 1, 2, 3].map((row) =>
        [0, 1, 2, 3, 4].map((column) => {
          const strength = [
            [0.2, 0.5, 0.8, 0.4, 0.15],
            [0.4, 0.9, 0.6, 0.3, 0.25],
            [0.1, 0.35, 0.55, 0.85, 0.5],
            [0.3, 0.15, 0.4, 0.6, 1],
          ][row]![column]!;
          return (
            <rect
              key={`${row}-${column}`}
              x={14 + column * 15}
              y={8 + row * 13}
              width={13}
              height={11}
              rx={1.5}
              fill={palette[0]}
              fillOpacity={strength}
              stroke={line}
              strokeWidth={0.5}
            />
          );
        }),
      )}
    </>
  ),
  table: ({ palette, line, muted }) => (
    <>
      <rect x={8} y={6} width={80} height={52} rx={3} fill="none" stroke={line} strokeWidth={1.5} />
      <rect x={8} y={6} width={80} height={11} rx={3} fill={line} fillOpacity={0.6} />
      {[0, 1, 2, 3].map((row) => (
        <g key={row}>
          {row > 0 && <path d={`M8 ${17 + row * 10.25}h80`} stroke={line} strokeWidth={1} />}
          <rect x={13} y={21 + row * 10.25} width={22} height={3} rx={1.5} fill={muted} />
          <rect x={44} y={21 + row * 10.25} width={16} height={3} rx={1.5} fill={muted} />
          <rect
            x={66}
            y={19.5 + row * 10.25}
            width={17}
            height={6}
            rx={1.5}
            fill={row === 1 ? palette[7] : row === 3 ? palette[2] : muted}
            fillOpacity={row === 1 || row === 3 ? 0.9 : 1}
          />
        </g>
      ))}
    </>
  ),
};
