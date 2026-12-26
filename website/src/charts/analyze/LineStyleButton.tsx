import { Popover, SegmentedControl, Stack, Text, UnstyledButton } from '@mantine/core';
import { useState } from 'react';

import { useChartTheme } from '../ChartColorsProvider';
import { isConfigColor } from '../config';
import { ConfigColorInput } from '../form/ConfigColorInput';
import { configColor, lighterColor } from '../theme';
import type { LineStyle } from './analysis';

interface Props {
  /** The line's name, such as "Average". */
  name: string;
  /** Where its style is in the config, such as "analysis.styles.average". */
  path: string;
  /** The color its series is drawn in. */
  seriesColor: string;
  value: LineStyle | undefined;
  /** Undefined once everything is at its default. */
  onChange: (style: LineStyle | undefined) => void;
}

type Style = NonNullable<LineStyle['style']>;

const styles: { value: Style; label: string }[] = [
  { value: 'dotted', label: 'Dotted' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'solid', label: 'Solid' },
];
const dashes = { solid: undefined, dashed: '6 5', dotted: '0.5 5' };

/** A little of a line as the chart draws it, which opens its color and style. */
export function LineStyleButton({ name, path, seriesColor, value = {}, onChange }: Props) {
  const theme = useChartTheme();
  const { color, style = 'dotted' } = value;
  const stroke = color ? configColor(color, theme) : lighterColor(seriesColor, theme);
  const change = (next: LineStyle) => onChange(next.color || next.style ? next : undefined);
  return (
    <Popover position="bottom-start" width={260} trapFocus returnFocus withArrow>
      <Popover.Target>
        <UnstyledButton aria-label={`Color and style of ${name}`} px={4} h={20} display="inline-flex" style={{ alignItems: 'center' }} bdrs="sm">
          <svg width={28} height={6} viewBox="0 0 28 6" aria-hidden focusable={false}>
            <line x1={3} y1={3} x2={25} y2={3} stroke={stroke} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={dashes[style]} />
          </svg>
        </UnstyledButton>
      </Popover.Target>
      <Popover.Dropdown aria-label={`Color and style of ${name}`}>
        <Stack gap="sm">
          {/* First, since a color field that has the focus opens its picker over what's below. */}
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Style
            </Text>
            <SegmentedControl
              aria-label="Style"
              data-path={`${path}.style`}
              size="xs"
              fullWidth
              data={styles}
              value={style}
              onChange={(next) => change({ ...(color && { color }), ...(next !== 'dotted' && { style: next as Style }) })}
            />
          </Stack>
          <ColorField
            path={`${path}.color`}
            value={color}
            onChange={(next) => change({ ...(next && { color: next }), ...(value.style && { style: value.style }) })}
          />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** Keeps what's being typed to itself until it's a color, since the chart can't be drawn with less. */
function ColorField({ path, value, onChange }: { path: string; value: string | undefined; onChange: (color: string | undefined) => void }) {
  const [text, setText] = useState(value ?? '');
  const works = text === '' || isConfigColor(text);
  return (
    <ConfigColorInput
      label="Color"
      description="Empty for the series’ color, a little lighter."
      placeholder="Automatic"
      size="sm"
      data-path={path}
      error={works ? undefined : 'Use a color such as “#257de0” or “teal”.'}
      value={text}
      onChange={(next) => {
        setText(next);
        if (next === '' || isConfigColor(next)) {
          onChange(next || undefined);
        }
      }}
    />
  );
}
