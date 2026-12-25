import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { bookmarkClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { BookmarkKind, type Bookmark as BookmarkMessage } from '../../gen/glint/v1/bookmark_pb';

/** Something that can be bookmarked. */
export interface BookmarkTarget {
  kind: 'chart' | 'dashboard' | 'document' | 'folder';
  id: string;
  name: string;
  /** A chart config's type, such as "series". Empty for anything else, or if it isn't known yet. */
  chartType?: string;
}

export interface Bookmark extends BookmarkTarget {
  /** The folder it's in. Empty for a folder at the top. */
  folderName: string;
}

interface BookmarksState {
  /** In the user's own order. Null until the first load. */
  items: Bookmark[] | null;
  error: string | null;
  /** The latest request. An older one's answer is out of date. */
  latest: string | null;
}

const initialState: BookmarksState = { items: null, error: null, latest: null };

const kindToProto = {
  chart: BookmarkKind.CHART,
  dashboard: BookmarkKind.DASHBOARD,
  document: BookmarkKind.DOCUMENT,
  folder: BookmarkKind.FOLDER,
};
const kindFromProto: Partial<Record<BookmarkKind, Bookmark['kind']>> = {
  [BookmarkKind.DASHBOARD]: 'dashboard',
  [BookmarkKind.DOCUMENT]: 'document',
  [BookmarkKind.FOLDER]: 'folder',
};

const toProto = ({ kind, id }: BookmarkTarget) => ({ kind: kindToProto[kind], id });

const fromProto = (list: BookmarkMessage[]): Bookmark[] =>
  list.map(({ item, name, chartType, folderName }) => ({
    kind: (item && kindFromProto[item.kind]) ?? 'chart',
    id: item?.id ?? '',
    name,
    chartType,
    folderName,
  }));

/** Tells bookmarks apart, whatever they're for. */
export const bookmarkKey = ({ kind, id }: BookmarkTarget) => `${kind}:${id}`;

export const isBookmarked = (items: Bookmark[] | null, target: BookmarkTarget) =>
  items?.some((item) => bookmarkKey(item) === bookmarkKey(target)) ?? false;

export const fetchBookmarks = createAsyncThunk<Bookmark[], void, { rejectValue: string }>(
  'bookmarks/fetch',
  async (_, api) => {
    try {
      return fromProto((await bookmarkClient.listBookmarks({})).bookmarks);
    } catch (error) {
      return api.rejectWithValue(errorMessage(error));
    }
  },
);

/** Adds or removes a bookmark. It shows at once, and goes back if the server refuses. */
export const setBookmarked = createAsyncThunk<
  Bookmark[],
  { target: BookmarkTarget; on: boolean },
  { rejectValue: string }
>('bookmarks/set', async ({ target, on }, api) => {
  try {
    const item = toProto(target);
    const { bookmarks } = on
      ? await bookmarkClient.addBookmark({ item })
      : await bookmarkClient.removeBookmark({ item });
    return fromProto(bookmarks);
  } catch (error) {
    void api.dispatch(fetchBookmarks());
    return api.rejectWithValue(errorMessage(error));
  }
});

/** Saves a new order, which shows at once. */
export const reorderBookmarks = createAsyncThunk<Bookmark[], Bookmark[], { rejectValue: string }>(
  'bookmarks/reorder',
  async (items, api) => {
    try {
      return fromProto((await bookmarkClient.reorderBookmarks({ items: items.map(toProto) })).bookmarks);
    } catch (error) {
      void api.dispatch(fetchBookmarks());
      return api.rejectWithValue(errorMessage(error));
    }
  },
);

const bookmarksSlice = createSlice({
  name: 'bookmarks',
  initialState,
  reducers: {
    bookmarksErrorDismissed: (state) => {
      state.error = null;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchBookmarks.pending, (state, { meta }) => {
        state.latest = meta.requestId;
      })
      .addCase(setBookmarked.pending, (state, { meta }) => {
        state.latest = meta.requestId;
        state.error = null;
        const { target, on } = meta.arg;
        const others = (state.items ?? []).filter((item) => bookmarkKey(item) !== bookmarkKey(target));
        state.items = on ? [...others, { ...target, folderName: '' }] : others;
      })
      .addCase(reorderBookmarks.pending, (state, { meta }) => {
        state.latest = meta.requestId;
        state.error = null;
        state.items = meta.arg;
      });
    for (const thunk of [fetchBookmarks, setBookmarked, reorderBookmarks]) {
      builder
        .addCase(thunk.fulfilled, (state, { payload, meta }) => {
          if (state.latest === meta.requestId) {
            state.items = payload;
          }
        })
        .addCase(thunk.rejected, (state, { payload }) => {
          state.error = payload ?? 'Something went wrong. Try again.';
        });
    }
  },
});

export const { bookmarksErrorDismissed } = bookmarksSlice.actions;
export const bookmarksReducer = bookmarksSlice.reducer;
