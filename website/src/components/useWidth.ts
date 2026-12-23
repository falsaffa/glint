import { useElementSize, useMergedRef } from '@mantine/hooks';
import { useCallback, useState } from 'react';

/**
 * An element's width in pixels, kept up to date. Mantine's own hook says 0 until
 * the frame after, so what depends on the width would jump. This measures the
 * element before it's first shown.
 */
export function useWidth<T extends HTMLElement = HTMLDivElement>() {
  const { ref: observe, width } = useElementSize<T>();
  const [first, setFirst] = useState(0);
  const measure = useCallback((node: T | null) => {
    if (node) {
      setFirst(node.getBoundingClientRect().width);
    }
  }, []);
  return { ref: useMergedRef(observe, measure), width: width || first };
}
