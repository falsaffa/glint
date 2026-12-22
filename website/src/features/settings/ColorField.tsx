import { ActionIcon, CloseIcon, ColorInput, ColorSwatch, Tooltip } from '@mantine/core';

/** The colors the server takes: hex, with no transparency. */
export const isHex = (color: string) => /^#[0-9a-f]{6}$/i.test(color);

interface Props {
  label: string;
  /** As chosen, or empty for Glint's own. */
  value: string;
  /** Glint's own color, which it is until someone chooses another. */
  own: string;
  /** What Glint does to it to keep it visible, if anything. */
  note?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** One of the organization's colors. Clearing it goes back to Glint's. */
export function ColorField({ label, value, own, note, disabled, onChange }: Props) {
  const wrong = value !== '' && !isHex(value);
  return (
    <ColorInput
      label={label}
      value={value}
      placeholder={own}
      disabled={disabled}
      onChange={(next) => {
        // "#abc" is short for "#aabbcc".
        const short = /^#[0-9a-f]{3}$/i.test(next.trim());
        onChange(short ? next.trim().replace(/[0-9a-f]/gi, '$&$&') : next.trim());
      }}
      // It would bring back the last color when someone clears the field.
      fixOnBlur={false}
      withPreview={false}
      withEyeDropper={false}
      leftSection={<ColorSwatch size={18} color={value !== '' && !wrong ? value : own} />}
      rightSection={
        value !== '' &&
        !disabled && (
          <Tooltip label="Use Glint’s color">
            <ActionIcon variant="subtle" color="gray" size="sm" aria-label={`Use Glint’s color for ${label}`} onClick={() => onChange('')}>
              <CloseIcon size="14" />
            </ActionIcon>
          </Tooltip>
        )
      }
      inputWrapperOrder={['label', 'input', 'description', 'error']}
      description={note}
      error={wrong ? 'Use hex, such as #12355b.' : undefined}
    />
  );
}
