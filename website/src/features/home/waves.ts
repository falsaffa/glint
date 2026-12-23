/*
 * A sea of dots, seen from just above it. The dots are a flat grid that waves
 * lift and drop, drawn in perspective: near the viewer they're large and far
 * apart, and toward the horizon they're small, close, and faint.
 */

/** Distances are in units of how far away the nearest row is. */
const nearest = 1;
const farthest = 6.5;
const rowGap = 0.095;
const dotGap = 0.05;
/** How far each row is moved along from the one before it. Straight columns would all point at the middle of the page. */
const slant = 0.4;

/** How high the sea is at a place and time: a few slow swells, crossing each other so that they never quite repeat. */
function swell(x: number, z: number, seconds: number): number {
  return (
    0.17 * Math.sin(x * 1.4 + z * 0.7 + seconds * 0.24) +
    0.11 * Math.sin(z * 1.6 - x * 0.6 - seconds * 0.33) +
    0.04 * Math.sin(x * 2.7 - z * 1.2 + seconds * 0.28)
  );
}

/** Draws the sea as it is after some seconds, across the bottom of a canvas of this size, in CSS pixels. */
export function drawWaves(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  seconds: number,
  color: string,
) {
  context.clearRect(0, 0, width, height);
  context.fillStyle = color;
  const middle = width / 2;
  const horizon = height * 0.31;
  // How large something one unit wide is at the nearest row. Narrow windows see a narrower sea, not a squashed one.
  const zoom = 620;
  const depth = height * 0.6;

  for (let z = farthest; z >= nearest; z -= rowGap) {
    const near = (farthest - z) / (farthest - nearest);
    // One path for each row, since filling is the slow part.
    context.globalAlpha = 0.18 + 0.82 * near ** 0.8;
    context.beginPath();
    const reach = ((middle + 20) * z) / zoom;
    const shift = (z * slant) % dotGap;
    for (let x = shift - Math.ceil(reach / dotGap) * dotGap; x <= reach; x += dotGap) {
      const up = swell(x, z, seconds);
      const left = middle + (x * zoom) / z;
      const top = horizon + (depth * (1 - up)) / z;
      // Crests catch the light, so their dots are larger.
      const radius = Math.max((2.3 + up * 3.4) / z ** 0.72, 0.45);
      context.moveTo(left + radius, top);
      context.arc(left, top, radius, 0, Math.PI * 2);
    }
    context.fill();
  }
  context.globalAlpha = 1;
}
