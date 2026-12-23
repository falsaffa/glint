import { Center, Loader } from '@mantine/core';
import { lazy, Suspense, type ComponentProps } from 'react';

const EChart = lazy(() => import('./EChart'));

/** ECharts, loaded when a chart first needs it. */
export function LazyEChart(props: ComponentProps<typeof EChart>) {
  return (
    <Suspense
      fallback={
        <Center h="100%">
          <Loader aria-label="Loading chart" />
        </Center>
      }
    >
      <EChart {...props} />
    </Suspense>
  );
}
