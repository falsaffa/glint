import { useState, type DragEvent } from 'react';

import { useAppDispatch } from '../../store';
import { bookmarkKey, reorderBookmarks, type Bookmark } from './bookmarksSlice';

// Other drags, such as text or Browse's folders, aren't ours.
const dragType = 'application/x-glint-bookmark';

/** Moves an item to another place in a list. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

/**
 * Rearranges bookmarks by dragging one onto another's place. The others make
 * way as it goes, and the order is saved on dropping, or forgotten if it's
 * dropped anywhere else. Pass all the bookmarks, even if only some are shown.
 */
export function useBookmarkDrag(items: Bookmark[]) {
  const dispatch = useAppDispatch();
  const [drag, setDrag] = useState<{ key: string; order: Bookmark[] } | null>(null);
  return {
    /** The bookmarks in the order to show them now. */
    shown: drag?.order ?? items,
    /** The one being dragged, if any is. */
    dragging: drag?.key ?? null,
    /** For what's around them all, so one can be dropped in the gaps too. */
    listProps: {
      onDragOver: (event: DragEvent) => {
        if (drag) {
          event.preventDefault();
        }
      },
      onDrop: (event: DragEvent) => {
        if (drag) {
          event.preventDefault();
          void dispatch(reorderBookmarks(drag.order));
          setDrag(null);
        }
      },
    },
    /** For each bookmark. A link in it needs draggable={false}, or its address is dragged instead. */
    itemProps: (key: string) => ({
      draggable: true,
      onDragStart: (event: DragEvent) => {
        event.dataTransfer?.setData(dragType, key);
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
        }
        setDrag({ key, order: items });
      },
      onDragOver: () => {
        if (!drag) {
          return;
        }
        const from = drag.order.findIndex((item) => bookmarkKey(item) === drag.key);
        const to = drag.order.findIndex((item) => bookmarkKey(item) === key);
        if (from !== to) {
          setDrag({ ...drag, order: moved(drag.order, from, to) });
        }
      },
      onDragEnd: () => setDrag(null),
    }),
  };
}
