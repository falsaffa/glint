import { ActionIcon, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { BookmarkIcon } from '../../components/icons';
import { useAppDispatch, useAppSelector } from '../../store';
import { isBookmarked, setBookmarked, type BookmarkTarget } from './bookmarksSlice';

/** Whether something is bookmarked, and a function that changes it. Null until bookmarks have loaded. */
export function useBookmark(target: BookmarkTarget) {
  const dispatch = useAppDispatch();
  const items = useAppSelector((state) => state.bookmarks.items);
  if (!items) {
    return null;
  }
  const on = isBookmarked(items, target);
  const toggle = async () => {
    const action = await dispatch(setBookmarked({ target, on: !on }));
    if (setBookmarked.rejected.match(action)) {
      notifications.show({ color: 'red', message: action.payload ?? 'The bookmark didn’t change. Try again.' });
    }
  };
  return { on, toggle: () => void toggle() };
}

interface BookmarkButtonProps {
  target: BookmarkTarget;
  /** Hides it until something is bookmarked, unless it has the keyboard's focus. */
  quiet?: boolean;
}

/** An icon that bookmarks something, filled in when it's bookmarked. */
export function BookmarkButton({ target, quiet = false }: BookmarkButtonProps) {
  const bookmark = useBookmark(target);
  if (!bookmark) {
    return null;
  }
  return (
    <Tooltip label={bookmark.on ? 'Remove bookmark' : 'Bookmark'} openDelay={300}>
      <ActionIcon
        variant="subtle"
        color={bookmark.on ? undefined : 'gray'}
        aria-label={`Bookmark ${target.name}`}
        aria-pressed={bookmark.on}
        onClick={bookmark.toggle}
        style={{ opacity: quiet && !bookmark.on ? 0 : 1, transition: 'opacity 100ms ease' }}
      >
        <BookmarkIcon size={18} filled={bookmark.on} />
      </ActionIcon>
    </Tooltip>
  );
}
