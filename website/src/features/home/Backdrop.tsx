import type { TimeOfDay } from './greetings';

const width = 1440;
const height = 560;
const lineCount = 22;

/**
 * One line of the backdrop, from the left edge to the right. Each is a little
 * further along the same slow waves than the one before, so together they
 * fold like a ribbon.
 */
function line(index: number): string {
  const t = index / (lineCount - 1);
  const points: string[] = [];
  for (let x = -20; x <= width + 20; x += 20) {
    const along = x / width;
    const y =
      height * (0.25 + 0.27 * t) +
      Math.sin(along * 5.2 + t * 2.4) * (70 - 46 * t) +
      Math.sin(along * 9.1 - t * 3.1 + 1) * (12 + 26 * t);
    points.push(`${x},${y.toFixed(1)}`);
  }
  return points.join(' ');
}

const lines = Array.from({ length: lineCount }, (_, i) => line(i));

/**
 * The home page's abstract background: soft light, tinted for the time of day,
 * and a ribbon of lines that nods to a line chart. It says nothing, so it's
 * hidden from screen readers. See docs/design-system/backdrop.md.
 */
export function Backdrop({ time }: { time: TimeOfDay }) {
  return (
    <div className="glint-backdrop" data-time={time} aria-hidden>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" focusable={false}>
        {lines.map((points, i) => (
          <polyline key={i} points={points} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
    </div>
  );
}
