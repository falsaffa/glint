import { Textarea, TextInput } from '@mantine/core';

import { useAppDispatch, useAppSelector } from '../../store';
import { descriptionChanged, nameChanged } from './querySlice';

/** The chart's name, edited where it's shown, at the top of the page. */
export function ChartHeading() {
  const dispatch = useAppDispatch();
  const name = useAppSelector((state) => state.query.name);
  return (
    <TextInput
      variant="unstyled"
      size="lg"
      flex={1}
      miw={0}
      aria-label="Chart name"
      placeholder="Untitled chart"
      value={name}
      maxLength={100}
      onChange={(event) => dispatch(nameChanged(event.currentTarget.value))}
      styles={{ input: { fontWeight: 700, fontSize: 'var(--mantine-h3-font-size)' } }}
    />
  );
}

/** The chart's description, in the Chart tab. */
export function ChartDescription() {
  const dispatch = useAppDispatch();
  const description = useAppSelector((state) => state.query.description);
  return (
    <Textarea
      label="Description"
      placeholder="What the chart shows, for those who find it"
      value={description}
      maxLength={1000}
      autosize
      minRows={1}
      maxRows={4}
      onChange={(event) => dispatch(descriptionChanged(event.currentTarget.value))}
    />
  );
}
