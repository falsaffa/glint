/**
 * Keeps the block a handle is in from being dragged while the handle itself
 * is, such as the line between two charts. ProseMirror makes each block
 * draggable as a whole, and the browser would start dragging it instead.
 * Returns what puts it back.
 */
export function holdStill(handle: Element): () => void {
  const block = handle.closest<HTMLElement>('[draggable="true"]');
  if (!block) {
    return () => {};
  }
  block.draggable = false;
  return () => {
    block.draggable = true;
  };
}
