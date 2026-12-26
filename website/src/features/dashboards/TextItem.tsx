import type { UnknownAction } from '@reduxjs/toolkit';
import type { Dispatch, SetStateAction } from 'react';

import type { Handles } from './DashboardGrid';
import { textDuplicated, textPadded, textRemoved, textWritten, type DashboardText } from './dashboardSlice';
import { TextSection } from './TextSection';

interface Props {
  text: DashboardText;
  handles: Handles | null;
  editing: boolean;
  /** Whether it's being written now. */
  writing: boolean;
  onWriting: Dispatch<SetStateAction<string | null>>;
  /** Why it can't be duplicated, if it can't. */
  duplicateBlocked: string | null;
  dispatch: (action: UnknownAction) => void;
}

/** Text on the grid, with what its buttons do. */
export function TextItem({ text, handles, editing, writing, onWriting, duplicateBlocked, dispatch }: Props) {
  const { id } = text;
  return (
    <TextSection
      text={text}
      editing={
        editing
          ? {
              handles,
              writing,
              onWriting: (on) => onWriting((now) => (on ? id : now === id ? null : now)),
              onChange: (markdown) => dispatch(textWritten({ id, markdown })),
              onPadding: (padding) => dispatch(textPadded({ id, padding })),
              onDuplicate: () => dispatch(textDuplicated(id)),
              duplicateBlocked,
              onRemove: () => dispatch(textRemoved(id)),
            }
          : undefined
      }
    />
  );
}
