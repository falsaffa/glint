import { useEffect, useEffectEvent, useRef, useState } from 'react';

/** How long something is in view before it counts as seen, so that scrolling past it doesn't. */
export const seenAfter = 1000;

/**
 * Tells which items in a scrolling list have been in view for a moment. Give
 * `list` to what scrolls, and `data-seen-id` to each item to watch. `onSeen`
 * may get an item more than once. Time in a hidden tab doesn't count.
 */
export function useSeen(ids: string[], onSeen: (ids: string[]) => void) {
  const [list, setList] = useState<HTMLElement | null>(null);
  // When each item in view came into it.
  const inView = useRef(new Map<string, number>());
  const seen = useEffectEvent(onSeen);
  const key = ids.join();

  useEffect(() => {
    const since = inView.current;
    if (!list) {
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const id = (target as HTMLElement).dataset.seenId ?? '';
          if (!isIntersecting) {
            since.delete(id);
          } else if (!since.has(id)) {
            since.set(id, Date.now());
          }
        }
      },
      { root: list, threshold: 0.6 },
    );
    list.querySelectorAll('[data-seen-id]').forEach((item) => observer.observe(item));
    return () => observer.disconnect();
    // Watches again once there are other items, which `key` stands for.
  }, [list, key]);

  useEffect(() => {
    const since = inView.current;
    if (!list) {
      return undefined;
    }
    const restart = () => since.forEach((_, id) => since.set(id, Date.now()));
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') {
        restart();
        return;
      }
      const now = Date.now();
      const done = [...since].filter(([, at]) => now - at >= seenAfter).map(([id]) => id);
      done.forEach((id) => since.delete(id));
      if (done.length > 0) {
        seen(done);
      }
    }, 200);
    return () => {
      clearInterval(timer);
      since.clear();
    };
  }, [list]);

  return setList;
}
