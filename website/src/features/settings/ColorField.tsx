import { ActionIcon, CloseIcon, ColorInput, ColorSwatch, Tooltip } from '@mantine/core';

/** The colors the server takes: hex, with no transparency. */
export const isHex = (color: string) => /^#[0-9a-f]{6}$/i.test(color);

interface Props {
  label: string;
  /** As chosen, or empty for Glint's own. */
  value: string;
  /** Glint's own color, which it is until someone chooses another. Those that were added have none. */
  own?: string;
  /** What Glint does to it to keep it visible, if anything. */
  note?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  /** For one that was added. */
  onRemove?: () => void;
}

/** One of the organization's colors. Clearing it goes back to Glint's, if Glint has one for it. */
export function ColorField({ label, value, own, note, disabled, onChange, onRemove }: Props) {
  const wrong = !isHex(value) && (value !== '' || own === undefined);
  const undo = onRemove
    ? { label: `Remove ${label}`, tip: 'Remove', act: onRemove }
    : { label: `Use Glint’s color for ${label}`, tip: 'Use Glint’s color', act: () => onChange('') };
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
      leftSection={<ColorSwatch size={18} color={isHex(value) ? value : (own ?? 'transparent')} />}
      rightSection={
        (value !== '' || onRemove) &&
        !disabled && (
          <Tooltip label={undo.tip}>
            <ActionIcon variant="subtle" color="gray" size="sm" aria-label={undo.label} onClick={undo.act}>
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
