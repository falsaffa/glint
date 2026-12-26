import { TagsInput, type TagsInputProps } from '@mantine/core';

interface Props extends Pick<TagsInputProps, 'label' | 'description' | 'error' | 'disabled' | 'aria-label'> {
  'data-path': string;
  value: number[];
  onChange: (percentiles: number[]) => void;
}

/** Chooses percentiles: common ones from a list, or any others typed in. */
export function PercentilesInput({ value, onChange, ...rest }: Props) {
  return (
    <TagsInput
      {...rest}
      size="sm"
      placeholder={value.length === 0 ? 'None' : undefined}
      data={['10', '25', '75', '90', '95', '99']}
      value={value.map(String)}
      onChange={(tags) => {
        // People may type "90%" or "90th". Anything that isn't a percentile doesn't become a tag.
        const chosen = tags
          .map((tag) => Number(tag.trim().replace(/(%|st|nd|rd|th)$/i, '')))
          .filter((percent) => percent >= 0.1 && percent <= 99.9);
        onChange([...new Set(chosen)].sort((a, b) => a - b));
      }}
      maxTags={10}
      acceptValueOnBlur
    />
  );
}
