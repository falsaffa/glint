import { Stack, Textarea, TextInput } from '@mantine/core';

import { useAppDispatch, useAppSelector } from '../../store';
import { descriptionChanged, nameChanged } from './querySlice';

/** The chart's name and description, edited where they're shown. */
export function ChartHeading() {
  const dispatch = useAppDispatch();
  const name = useAppSelector((state) => state.query.name);
  const description = useAppSelector((state) => state.query.description);
  return (
    <Stack gap={0} flex={1} miw={0}>
      <TextInput
        variant="unstyled"
        size="lg"
        aria-label="Chart name"
        placeholder="Untitled chart"
        value={name}
        maxLength={100}
        onChange={(event) => dispatch(nameChanged(event.currentTarget.value))}
        styles={{ input: { fontWeight: 700, fontSize: 'var(--mantine-h3-font-size)' } }}
      />
      <Textarea
        variant="unstyled"
        size="sm"
        aria-label="Description"
        placeholder="Add a description"
        value={description}
        maxLength={1000}
        autosize
        minRows={1}
        maxRows={4}
        onChange={(event) => dispatch(descriptionChanged(event.currentTarget.value))}
        // No room kept below the text, so the chart editor sits close under it.
        styles={{ input: { paddingBlock: 0, minHeight: 0, color: 'var(--mantine-color-dimmed)' } }}
      />
    </Stack>
  );
}
