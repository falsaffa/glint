import { createContext, useContext, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';

import { organizationTop } from './FolderPicker';
import { atLeast, type Folder } from './foldersSlice';
import { withDescendants } from './tree';

/*
 * Moving folders and charts by dragging them onto a folder, in the list or in
 * the tree beside it. Folders can also go on the Organization heading, for the
 * top of the organization's folders. Move… in each menu does the same without
 * a mouse.
 */

/** Something being dragged. */
export interface Dragged {
  kind: 'folder' | 'chart' | 'dashboard' | 'document';
  id: string;
  name: string;
  /** Where it is now: a folder's id, or `organizationTop`. */
  from: string;
}

interface DragMove {
  dragged: Dragged | null;
  over: string | null;
  start: (item: Dragged) => void;
  end: () => void;
  setOver: (target: string | null) => void;
  canDrop: (target: string) => boolean;
  drop: (item: Dragged, target: string) => void;
}

const Context = createContext<DragMove | null>(null);

// Other pages' drags, such as text or files, aren't ours.
const type = 'application/x-glint-item';

interface ProviderProps {
  folders: Folder[];
  /** Whether folders can go at the top level. */
  canCreateTopLevel: boolean;
  /** Called with a valid move. */
  onMove: (item: Dragged, target: string) => void;
  children: ReactNode;
}

export function DragMoveProvider({ folders, canCreateTopLevel, onMove, children }: ProviderProps) {
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const allowed = (item: Dragged | null, target: string) => {
    if (!item || target === item.from) {
      return false;
    }
    if (target === organizationTop) {
      // Only folders go at the top, and only if the setting allows it.
      return item.kind === 'folder' && canCreateTopLevel;
    }
    const folder = folders.find((f) => f.id === target);
    if (!folder || !atLeast(folder.access, 'editor')) {
      return false;
    }
    // A folder can't go inside itself.
    return item.kind !== 'folder' || !withDescendants(folders, item.id).has(target);
  };

  const value: DragMove = {
    dragged,
    over,
    start: setDragged,
    end: () => {
      setDragged(null);
      setOver(null);
    },
    setOver,
    canDrop: (target) => allowed(dragged, target),
    drop: (item, target) => {
      setDragged(null);
      setOver(null);
      if (allowed(item, target)) {
        onMove(item, target);
      }
    },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Props that make an element draggable, outside a provider nothing. */
export function useDragSource() {
  const context = useContext(Context);
  return (item: Dragged) =>
    context
      ? {
          draggable: true,
          onDragStart: (event: DragEvent) => {
            event.stopPropagation();
            event.dataTransfer?.setData(type, item.id);
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = 'move';
            }
            context.start(item);
          },
          onDragEnd: () => context.end(),
          style: context.dragged?.id === item.id ? { opacity: 0.5 } : undefined,
        }
      : {};
}

const overStyle: CSSProperties = {
  outline: '2px dashed var(--mantine-primary-color-filled)',
  outlineOffset: -2,
  backgroundColor: 'var(--mantine-primary-color-light)',
};

/** Props that let things be dropped on an element, to move them into `target`. */
export function useDropTarget() {
  const context = useContext(Context);
  return (target: string) => {
    if (!context?.dragged || !context.canDrop(target)) {
      return {};
    }
    const { dragged } = context;
    return {
      onDragOver: (event: DragEvent) => {
        event.preventDefault();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = 'move';
        }
        if (context.over !== target) {
          context.setOver(target);
        }
      },
      onDragLeave: (event: DragEvent) => {
        // Moving onto something inside the target isn't leaving it.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          context.setOver(null);
        }
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        event.stopPropagation();
        context.drop(dragged, target);
      },
      'data-drop-target': context.over === target || undefined,
      style: context.over === target ? overStyle : undefined,
    };
  };
}

type Props = { style?: CSSProperties } & Record<string, unknown>;

/** Puts drag and drop props together on one element, styles included. */
export function mergeDragProps(a: Props, b: Props): Props {
  return { ...a, ...b, style: a.style || b.style ? { ...a.style, ...b.style } : undefined };
}
