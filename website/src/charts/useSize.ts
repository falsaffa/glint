import { useElementSize, useMergedRef } from '@mantine/hooks';
import { useCallback, useState } from 'react';

/**
 * An element's size in pixels, kept up to date. Mantine's own hook says 0 until
 * the frame after, so what depends on the size would jump. This measures the
 * element before it's first shown. It's 0 only where nothing has a size, as in tests.
 */
export function useSize() {
  const { ref: observe, width, height } = useElementSize();
  const [first, setFirst] = useState({ width: 0, height: 0 });
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (node) {
      const { width, height } = node.getBoundingClientRect();
      setFirst({ width, height });
    }
  }, []);
  const known = width > 0 || height > 0;
  return { ref: useMergedRef(observe, measure), width: known ? width : first.width, height: known ? height : first.height };
}
