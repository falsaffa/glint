import { Box, Stack } from '@mantine/core';
import { useElementSize } from '@mantine/hooks';
import { useMemo, type ReactNode } from 'react';

import { columns, floatUp, gap, pixelHeight, readingOrder, rowHeight, stackBelow, type Placed } from './layout';

interface Props<T extends Placed> {
  items: T[];
  children: (item: T) => ReactNode;
}

/**
 * Lays charts out on the 16-column grid, which fills the page's width. Rows
 * follow the column width, so charts keep their shape. On a narrow screen,
 * charts stack in reading order.
 */
export function DashboardGrid<T extends Placed>({ items, children }: Props<T>) {
  const { ref, width } = useElementSize();
  const placed = useMemo(() => floatUp(items), [items]);
  // Until the width is known, it's laid out as a grid.
  const stacked = width > 0 && width < stackBelow;
  const row = rowHeight(width || 1040);

  return (
    <Box ref={ref}>
      {stacked ? (
        <Stack gap={gap}>
          {readingOrder(placed).map((item) => (
            <Box key={item.id} h={pixelHeight(item.place.height, 40)}>
              {children(item)}
            </Box>
          ))}
        </Stack>
      ) : (
        <Box
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridAutoRows: `${row}px`,
            gap,
          }}
        >
          {placed.map((item) => (
            <Box
              key={item.id}
              miw={0}
              style={{
                gridColumn: `${item.place.column + 1} / span ${item.place.width}`,
                gridRow: `${item.place.row + 1} / span ${item.place.height}`,
              }}
            >
              {children(item)}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
