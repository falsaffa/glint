import type { CSSProperties, ReactNode } from 'react';

/**
 * A slow, colored light around the one thing a page is about. It says nothing,
 * so it's hidden from screen readers. See docs/design-system/glow.md.
 */
export function Glow({ children, radius, style }: { children: ReactNode; radius?: string; style?: CSSProperties }) {
  return (
    <div className="glint-glow" style={{ ...(radius && { '--glint-glow-radius': radius }), ...style } as CSSProperties}>
      <div className="glint-glow-light" aria-hidden />
      <div className="glint-glow-edge" aria-hidden />
      {children}
    </div>
  );
}
