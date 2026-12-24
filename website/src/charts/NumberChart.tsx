import { Box, Stack, Text } from '@mantine/core';

import { useChartTheme } from './ChartColorsProvider';
import { comparisonLine, describeNumber, noValue } from './numberWords';
import type { ResolvedNumberChart } from './resolve';
import { ChartTitle } from './TableChart';
import { configColor } from './theme';
import { useSize } from './useSize';

/** The number's weight, which its width is measured in. */
const weight = 650;
/** Its line height, as a share of its size. */
const lineHeight = 1.1;
/** The largest it gets, so that a full page still has room below it. */
const largest = 120;
/** The smallest, in a box too small for anything else. */
const smallest = 12;
/** What's around the number, in pixels: its label, and the comparison. */
const labelHeight = 22;
const comparisonHeight = 24;

/**
 * Draws one number, large, with its label above and its comparison below, as
 * real text. The number takes the room that's left, and is never cut short.
 */
export function NumberChart({ chart }: { chart: ResolvedNumberChart }) {
  const theme = useChartTheme();
  const { config } = chart;
  const { ref, width, height } = useSize();
  const shown = chart.text ?? noValue;
  const line = comparisonLine(chart);
  const tone = chart.comparison?.change?.tone;
  const color = tone ? configColor(tone, theme) : theme.text;
  const label = config.value.label;
  const room = height - (label ? labelHeight : 0) - (line ? comparisonHeight : 0);
  const size = width > 0 && room > 0 ? fitNumber(measure(shown), width, room, chart.text === null) : 48;
  return (
    <Stack component="figure" m={0} gap="xs" h="100%" aria-label={describeNumber(chart)} style={{ overflow: 'hidden' }}>
      <ChartTitle title={config.title} />
      <Stack ref={ref} gap={2} flex={1} mih={0} justify="center" miw={0}>
        {label && (
          <Text fz={14} lh={`${labelHeight - 2}px`} c={theme.mutedText} truncate title={label}>
            {label}
          </Text>
        )}
        <Text
          fz={size}
          fw={chart.text === null ? 400 : weight}
          lh={lineHeight}
          c={chart.text === null ? theme.mutedText : theme.text}
          style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' }}
        >
          {shown}
        </Text>
        {line && (
          <Text fz={14} lh={`${comparisonHeight - 4}px`} c={theme.mutedText} truncate title={line.words}>
            {line.arrow && (
              <Box component="span" c={color} aria-hidden mr={4}>
                {line.arrow}
              </Box>
            )}
            <Box component="span" c={tone ? color : theme.text} fw={500}>
              {line.words}
            </Box>
          </Text>
        )}
      </Stack>
    </Stack>
  );
}

/**
 * The size that fits a number in the width and height, in pixels, from how
 * wide it is at 1 pixel in the page's own font. So it's never cut short.
 */
export function fitNumber(measured: number, width: number, height: number, muted = false): number {
  // A little room, for the font's own spacing and for rounding.
  const byWidth = (width * 0.96) / measured;
  const byHeight = height / lineHeight;
  return Math.floor(Math.max(smallest, Math.min(muted ? largest / 3 : largest, byWidth, byHeight)));
}

let context: CanvasRenderingContext2D | null | undefined;

/** How wide the text is at 1 pixel, in the page's font. Without a canvas, it guesses. */
function measure(text: string): number {
  if (context === undefined) {
    try {
      context = document.createElement('canvas').getContext('2d');
    } catch {
      context = null;
    }
  }
  if (!context) {
    return text.length * 0.62;
  }
  const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
  context.font = `${weight} 100px ${family}`;
  // Letters are set 0.02em closer.
  return context.measureText(text).width / 100 - text.length * 0.02 + 0.02;
}
