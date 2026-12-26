import { ActionIcon, ColorInput, ColorSwatch, Menu, type ColorInputProps } from '@mantine/core';
import { useEyeDropper } from '@mantine/hooks';

import { PlusMinusIcon } from '../../components/icons';
import { useChartTheme } from '../ChartColorsProvider';
import { configColor } from '../theme';

interface Props extends Pick<ColorInputProps, 'label' | 'description' | 'error' | 'size' | 'placeholder'> {
  value: string;
  onChange: (value: string) => void;
  'data-path'?: string;
}

/**
 * A color in a chart config: picked, typed, or named. "positive" and
 * "negative" stay names, so the chart follows the organization's colors.
 */
export function ConfigColorInput({ value, onChange, ...props }: Props) {
  const theme = useChartTheme();
  const { supported, open } = useEyeDropper();

  async function pickFromScreen() {
    try {
      const picked = await open();
      if (picked) {
        onChange(picked.sRGBHex);
      }
    } catch {
      // Pressing Escape while picking ends up here, and changes nothing.
    }
  }

  return (
    <ColorInput
      {...props}
      value={value}
      onChange={onChange}
      // The config also takes names, such as "teal", which this would erase.
      fixOnBlur={false}
      swatches={theme.palette}
      swatchesPerRow={8}
      withPreview={false}
      leftSection={<ColorSwatch size={18} color={value === '' ? 'transparent' : configColor(value, theme)} />}
      rightSection={
        <Menu position="bottom-end" withinPortal>
          <Menu.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label={`Good or bad color for ${typeof props.label === 'string' ? props.label : 'this'}`}
            >
              <PlusMinusIcon size={14} />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>Follows your organization’s colors</Menu.Label>
            {(['positive', 'negative'] as const).map((name) => (
              <Menu.Item key={name} leftSection={<ColorSwatch size={14} color={theme[name]} />} onClick={() => onChange(name)}>
                {name === 'positive' ? 'Positive' : 'Negative'}
              </Menu.Item>
            ))}
            {supported && (
              <>
                <Menu.Divider />
                <Menu.Item onClick={() => void pickFromScreen()}>Pick from the screen</Menu.Item>
              </>
            )}
          </Menu.Dropdown>
        </Menu>
      }
    />
  );
}
