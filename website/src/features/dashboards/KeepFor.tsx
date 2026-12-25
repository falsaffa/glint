import { Group, NativeSelect, NumberInput } from '@mantine/core';
import { useState } from 'react';

import { mostMinutes } from './keeping';

interface Props {
  /** What it starts as. */
  minutes: number;
  /** Null while it isn't a time that can be saved. */
  onChange: (minutes: number | null) => void;
  disabled?: boolean;
}

const units = { minutes: 1, hours: 60 };
type Unit = keyof typeof units;

/** How long to keep results: a number of minutes or hours, up to a day. */
export function KeepFor({ minutes, onChange, disabled }: Props) {
  const [unit, setUnit] = useState<Unit>(minutes >= 60 && minutes % 60 === 0 ? 'hours' : 'minutes');
  const [amount, setAmount] = useState<number | string>(minutes / units[unit]);

  const read = (value: number | string, by: Unit) => {
    const total = Number(value) * units[by];
    return Number.isInteger(total) && total >= 1 && total <= mostMinutes ? total : null;
  };
  const change = (value: number | string, by: Unit) => {
    setAmount(value);
    setUnit(by);
    onChange(read(value, by));
  };
  const most = mostMinutes / units[unit];
  return (
    <Group gap="xs" align="flex-start">
      <NumberInput
        aria-label="How long to keep results"
        min={1}
        max={most}
        clampBehavior="none"
        allowDecimal={false}
        allowNegative={false}
        value={amount}
        error={!disabled && read(amount, unit) === null && `Choose from 1 to ${most.toLocaleString()}`}
        onChange={(value) => change(value, unit)}
        disabled={disabled}
        w={150}
      />
      <NativeSelect
        aria-label="Minutes or hours"
        data={Object.keys(units)}
        value={unit}
        onChange={(event) => change(amount, event.currentTarget.value as Unit)}
        disabled={disabled}
        w={110}
      />
    </Group>
  );
}
