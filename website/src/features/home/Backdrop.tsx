import { useComputedColorScheme } from '@mantine/core';
import { useReducedMotion } from '@mantine/hooks';
import { useEffect, useRef } from 'react';

import type { TimeOfDay } from './greetings';
import { drawWaves } from './waves';

/** Waves this slow look the same at 30 frames a second as at 60, for half the work. */
const frameTime = 1000 / 30;

/**
 * The home page's abstract background: a sea of dots that rolls slowly away
 * under the greeting, and a soft light over it, tinted for the time of day.
 * It says nothing, so it's hidden from screen readers. See
 * docs/design-system/backdrop.md.
 */
export function Backdrop({ time }: { time: TimeOfDay }) {
  return (
    <div className="glint-backdrop" data-time={time} aria-hidden>
      <Waves />
    </div>
  );
}

function Waves() {
  const ref = useRef<HTMLCanvasElement>(null);
  const still = useReducedMotion();
  // The dots' color is CSS's, and is read again when it changes.
  const scheme = useComputedColorScheme('light');

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      return;
    }
    const color = getComputedStyle(canvas).color;
    /** How long the waves have rolled, in seconds. It stops while they aren't seen, so they never jump. */
    let rolled = 0;
    let last: number | null = null;
    let frame = 0;
    const draw = () => drawWaves(context, canvas.clientWidth, canvas.clientHeight, rolled, color);

    const roll = (now: number) => {
      frame = requestAnimationFrame(roll);
      const passed = last === null ? frameTime : now - last;
      // A little less than a whole frame, since a screen's own frames don't fall exactly on ours.
      if (passed < frameTime - 4) {
        return;
      }
      last = now;
      rolled += Math.min(passed, 100) / 1000;
      draw();
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      last = null;
    };

    const resized = new ResizeObserver(() => {
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      draw();
    });
    resized.observe(canvas);
    // Scrolled out of sight, they rest. The browser itself rests them in a hidden tab.
    const seen = new IntersectionObserver((entries) => {
      stop();
      if (!still && entries.at(-1)?.isIntersecting) {
        frame = requestAnimationFrame(roll);
      }
    });
    seen.observe(canvas);
    return () => {
      stop();
      resized.disconnect();
      seen.disconnect();
    };
  }, [still, scheme]);

  return <canvas ref={ref} />;
}
