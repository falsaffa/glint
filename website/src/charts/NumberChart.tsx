import { Box, Stack, Text } from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';

import { useChartTheme } from './ChartColorsProvider';
import { compileSparkline } from './compile';
import { LazyEChart } from './LazyEChart';
import { comparisonLine, describeHistory, describeNumber, noValue } from './numberWords';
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
/** The sparkline's height: it gets shorter in a small box, and below the least it's left out. */
const leastLine = 24;
const tallestLine = 96;
const lineGap = 8;
/** How much of its size the number gives up to make room for a sparkline, at most. */
const shrinkForLine = 2 / 3;

/**
 * Draws one number, large, with its label above and its comparison below, as
 * real text, and its history as a sparkline below that. The number takes the
 * room that's left, and is never cut short.
 */
export function NumberChart({ chart }: { chart: ResolvedNumberChart }) {
  const theme = useChartTheme();
  const { config } = chart;
  const { ref, width, height } = useSize();
  const fonts = useFontsLoaded();
  const shown = chart.text ?? noValue;
  const hasSize = width > 0;
  const measured = useMemo(() => (hasSize ? measure(shown, fonts) : 0), [shown, hasSize, fonts]);
  const line = comparisonLine(chart);
  const tone = chart.comparison?.change?.tone;
  const color = tone ? configColor(tone, theme) : theme.text;
  const label = config.value.label;
  const room = height - (label ? labelHeight : 0) - (line ? comparisonHeight : 0);
  const { size, lineHeight: sparkline } =
    width > 0 && room > 0
      ? fitWithLine(measured, width, room, chart.text === null, chart.history !== null)
      : { size: 48, lineHeight: chart.history ? tallestLine : 0 };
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
          style={numberStyle}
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
        {chart.history && sparkline > 0 && <Sparkline chart={chart} height={sparkline} />}
      </Stack>
    </Stack>
  );
}

function Sparkline({ chart, height }: { chart: ResolvedNumberChart; height: number }) {
  const theme = useChartTheme();
  const option = useMemo(() => compileSparkline(chart, theme), [chart, theme]);
  return (
    <Box h={height} mt={lineGap - 2} style={{ flexShrink: 0 }}>
      <LazyEChart option={option} label={describeHistory(chart) ?? 'A line of one value.'} />
    </Box>
  );
}

/**
 * The number's size, and the sparkline's height, if there's room for one. The
 * number comes first: it gives up at most a third of its size for the line.
 */
export function fitWithLine(
  measured: number,
  width: number,
  height: number,
  muted: boolean,
  hasLine: boolean,
): { size: number; lineHeight: number } {
  const alone = fitNumber(measured, width, height, muted);
  const below = height - leastLine - lineGap;
  const shared = below > 0 ? fitNumber(measured, width, below, muted) : 0;
  if (!hasLine || shared < alone * shrinkForLine) {
    return { size: alone, lineHeight: 0 };
  }
  return { size: shared, lineHeight: Math.min(tallestLine, Math.floor(height - shared * lineHeight - lineGap)) };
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

/** How the number is set. It's measured set the same way. */
const numberStyle = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' } as const;

const widths = new Map<string, number>();

/**
 * How wide the text is at 1 pixel, set as the number is, in the page's font.
 * It's measured in the page, since a canvas can't set figures of equal width,
 * and again once more fonts have loaded. Where nothing has a size, as in
 * tests, it guesses.
 */
function measure(text: string, fonts: number): number {
  const key = `${fonts} ${text}`;
  const known = widths.get(key);
  if (known !== undefined) {
    return known;
  }
  const probe = document.createElement('span');
  Object.assign(probe.style, numberStyle, {
    position: 'absolute',
    visibility: 'hidden',
    fontSize: '100px',
    fontWeight: String(weight),
  });
  probe.textContent = text;
  document.body.append(probe);
  const { width } = probe.getBoundingClientRect();
  probe.remove();
  const result = width > 0 ? width / 100 : text.length * 0.62;
  widths.set(key, result);
  return result;
}

/** Changes once the page's fonts have loaded, so that what was measured before is measured again. */
function useFontsLoaded(): number {
  const [loaded, setLoaded] = useState(0);
  useEffect(() => {
    const fonts = document.fonts as FontFaceSet | undefined;
    if (!fonts) {
      return;
    }
    const done = () => setLoaded((count) => count + 1);
    fonts.addEventListener('loadingdone', done);
    void fonts.ready.then(done);
    return () => fonts.removeEventListener('loadingdone', done);
  }, []);
  return loaded;
}
