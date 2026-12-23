import { Card, MantineProvider, mergeThemeOverrides, SimpleGrid, Table } from '@mantine/core';
import { useId, useMemo } from 'react';

import { Chart } from '../../charts/Chart';
import { ChartColorsProvider } from '../../charts/ChartColorsProvider';
import { colorSamples } from '../../charts/samples/colors';
import type { ChartColors, Mode } from '../../charts/theme';
import { cssVariablesResolver, theme } from '../../design/theme';

/*
 * Mantine draws these by the page's mode, even inside a preview in the other
 * one. Its CSS variables do follow the preview, so they're given here.
 */
const border = 'var(--mantine-color-default-border)';
const previewTheme = mergeThemeOverrides(theme, {
  components: {
    Card: Card.extend({
      styles: { root: { background: 'var(--mantine-color-body)', color: 'var(--mantine-color-text)', borderColor: border } },
    }),
    Table: Table.extend({ defaultProps: { borderColor: border } }),
  },
});

/** Every kind of coloring on made-up data, in light or dark mode, whichever the page itself is in. */
export function ColorPreview({ colors, mode }: { colors: ChartColors; mode: Mode }) {
  const count = colors.light.palette.length;
  const charts = useMemo(() => colorSamples(count), [count]);
  const id = `preview-${useId().replace(/\W/g, '')}`;
  return (
    <div id={id} data-testid="preview" data-mantine-color-scheme={mode}>
      {/* Its own provider, so that the text and lines around the charts change mode too. */}
      <MantineProvider
        theme={previewTheme}
        cssVariablesResolver={cssVariablesResolver}
        cssVariablesSelector={`#${id}`}
        getRootElement={() => document.getElementById(id) ?? undefined}
        forceColorScheme={mode}
      >
        <ChartColorsProvider colors={colors}>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            {charts.map(({ name, config, data }) => (
              <Card key={name} withBorder padding="sm">
                <Chart config={config} data={data} height={260} />
              </Card>
            ))}
          </SimpleGrid>
        </ChartColorsProvider>
      </MantineProvider>
    </div>
  );
}
