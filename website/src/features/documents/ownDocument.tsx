import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Provider } from 'react-redux';

import { useAppDispatch, useAppStore, type AppDispatch, type RootState } from '../../store';
import {
  chartQueued,
  chartRunsCancelled,
  documentReducer,
  runLinkedChart,
  runningAtOnce,
  runUnsavedChart,
  type Document,
  type DocumentState,
  type ImageUploads,
} from './documentSlice';
import { RunQueue } from './runQueue';

type AppStore = ReturnType<typeof useAppStore>;

/**
 * The app's store, but with an open document of its own. What's about the
 * document stays here, and the rest goes to the app's.
 */
export function storeWithOwnDocument(app: AppStore, start: DocumentState): AppStore {
  let own = start;
  let seen = app.getState();
  let state: RootState = { ...seen, document: own };
  const listeners = new Set<() => void>();
  const getState = () => {
    const now = app.getState();
    if (now !== seen || state.document !== own) {
      seen = now;
      state = { ...now, document: own };
    }
    return state;
  };
  const dispatch = ((action: unknown) => {
    if (typeof action === 'function') {
      return (action as (...args: unknown[]) => unknown)(dispatch, getState, undefined);
    }
    const known = action as { type: string };
    if (!known.type.startsWith('document/')) {
      return app.dispatch(known);
    }
    own = documentReducer(own, known);
    listeners.forEach((listener) => listener());
    return known;
  }) as AppDispatch;
  const subscribe = (listener: () => void) => {
    const leave = app.subscribe(listener);
    listeners.add(listener);
    return () => {
      leave();
      listeners.delete(listener);
    };
  };
  return { ...app, getState, dispatch, subscribe };
}

/**
 * Shows a document that isn't the one open, such as a context entry's copy, to
 * everything in it as if it were: the open one, and any changes to it, stay as
 * they are. Only the document it starts with counts.
 */
export function OwnDocument({
  document,
  imageUploads,
  editing,
  children,
}: {
  document: Document;
  imageUploads: ImageUploads;
  editing: boolean;
  children: ReactNode;
}) {
  const app = useAppStore();
  const [store] = useState(() =>
    storeWithOwnDocument(app, {
      id: document.id,
      opening: null,
      saved: document,
      draft: editing ? document : null,
      error: null,
      runs: {},
      imageUploads,
      uploads: {},
    }),
  );
  return <Provider store={store}>{children}</Provider>;
}

/**
 * Runs each chart of an OwnDocument once it comes near the screen, a few at a
 * time. It's in no document that the server could run, so its SQL goes with it.
 */
export function useOwnRuns(): (chartId: string) => void {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const visit = useRef<{ queue: RunQueue; runs: Set<{ abort: () => void }> } | null>(null);
  useEffect(() => {
    const now = { queue: new RunQueue(runningAtOnce), runs: new Set<{ abort: () => void }>() };
    visit.current = now;
    return () => {
      now.queue.clear();
      now.runs.forEach((run) => run.abort());
      visit.current = null;
      dispatch(chartRunsCancelled());
    };
  }, [dispatch]);
  return useCallback(
    (chartId) => {
      const now = visit.current;
      const { id, runs, draft, saved } = store.getState().document;
      if (!now || !id || runs[chartId]) {
        return;
      }
      // Only while it's edited, until it's made a copy.
      const linked = (draft ?? saved)?.blocks.some((b) => b.id === chartId && b.kind === 'link');
      dispatch(chartQueued({ documentId: id, chartId }));
      now.queue.add(() => {
        const run = linked ? dispatch(runLinkedChart(chartId)) : dispatch(runUnsavedChart(chartId));
        now.runs.add(run);
        return run.finally(() => now.runs.delete(run));
      });
    },
    [dispatch, store],
  );
}
