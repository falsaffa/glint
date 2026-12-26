import { timestampDate } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { notificationClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import {
  NotificationTargetKind,
  type ListNotificationsResponse,
  type Notification as NotificationMessage,
} from '../../gen/glint/v1/notification_pb';
import { sessionEnded, signOut } from '../session/sessionSlice';

export interface NotificationTarget {
  kind: 'user' | 'group' | 'chart' | 'dashboard' | 'folder' | 'context' | 'suggestion' | 'auditLog' | 'email';
  /** Empty if it's gone, such as a group that was deleted, or if there's only one, as for the audit log. */
  id: string;
}

export interface Notification {
  id: string;
  title: string;
  detail: string;
  target: NotificationTarget;
  /** Milliseconds since 1970. */
  createdAt: number;
  read: boolean;
}

interface NotificationsState {
  /** How many the user hasn't read, listed yet or not. */
  unread: number;
  /** Newest first, as far back as they've been loaded. Null until the first load. */
  items: Notification[] | null;
  /** Whether there are older ones to load. */
  more: boolean;
  loadingOlder: boolean;
  error: { message: string; /** What to try again, if it was loading. */ load: 'newest' | 'older' | null } | null;
  /** When the newest were last loaded, for how long ago each one was. */
  loadedAt: number;
  /** The latest request that counts what's unread. An older one's count is out of date. */
  latest: string | null;
}

const initialState: NotificationsState = {
  unread: 0,
  items: null,
  more: false,
  loadingOlder: false,
  error: null,
  loadedAt: 0,
  latest: null,
};

const kinds: Partial<Record<NotificationTargetKind, NotificationTarget['kind']>> = {
  [NotificationTargetKind.USER]: 'user',
  [NotificationTargetKind.GROUP]: 'group',
  [NotificationTargetKind.CHART]: 'chart',
  [NotificationTargetKind.DASHBOARD]: 'dashboard',
  [NotificationTargetKind.CONTEXT]: 'context',
  [NotificationTargetKind.SUGGESTION]: 'suggestion',
  [NotificationTargetKind.AUDIT_LOG]: 'auditLog',
  [NotificationTargetKind.EMAIL]: 'email',
};

const fromProto = ({ id, title, detail, target, createdAt, read }: NotificationMessage): Notification => ({
  id,
  title,
  detail,
  target: { kind: kinds[target?.kind ?? NotificationTargetKind.UNSPECIFIED] ?? 'folder', id: target?.id ?? '' },
  createdAt: createdAt ? timestampDate(createdAt).getTime() : 0,
  read,
});

const page = ({ notifications, more, unread }: ListNotificationsResponse) => ({
  items: notifications.map(fromProto),
  more,
  unread,
  at: Date.now(),
});
type Page = ReturnType<typeof page>;

interface Refused {
  rejectValue: string;
}

const unknownError = 'Something went wrong. Try again.';

/** Counts what's unread, for the bell. It runs by itself, so a failure isn't shown. */
export const countUnread = createAsyncThunk('notifications/countUnread', async () => {
  return (await notificationClient.countUnreadNotifications({})).unread;
});

/** Loads the newest. Once the panel is open, new ones join what it has. */
export const fetchNewest = createAsyncThunk<Page, { afresh: boolean }, Refused>(
  'notifications/fetchNewest',
  async (_, api) => {
    try {
      return page(await notificationClient.listNotifications({}));
    } catch (error) {
      return api.rejectWithValue(errorMessage(error));
    }
  },
);

/** Loads those before the oldest one loaded, whose ID it takes. */
export const fetchOlder = createAsyncThunk<Page, string, Refused>('notifications/fetchOlder', async (before, api) => {
  try {
    return page(await notificationClient.listNotifications({ before }));
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

/** Marks some as read, which shows at once. One that isn't saved is unread the next time the panel opens. */
export const markRead = createAsyncThunk('notifications/markRead', async (ids: string[]) => {
  return (await notificationClient.markNotificationsRead({ ids })).unread;
});

/** Marks every one as read, those not loaded too. */
export const markAllRead = createAsyncThunk<number, void, Refused>('notifications/markAllRead', async (_, api) => {
  try {
    return (await notificationClient.markAllNotificationsRead({})).unread;
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

const notificationsSlice = createSlice({
  name: 'notifications',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      // They're the user's own, so the next one never sees them.
      .addCase(signOut.fulfilled, () => initialState)
      .addCase(sessionEnded, () => initialState)
      .addCase(fetchNewest.fulfilled, (state, { payload, meta }) => {
        const loaded = state.items ?? [];
        const known = new Map(loaded.map((item) => [item.id, item]));
        // One read here meanwhile stays read.
        const newest = payload.items.map((item) => (known.get(item.id)?.read ? { ...item, read: true } : item));
        if (meta.arg.afresh || !newest.some((item) => known.has(item.id))) {
          state.items = newest;
          state.more = payload.more;
        } else {
          const listed = new Set(newest.map((item) => item.id));
          state.items = [...newest, ...loaded.filter((item) => !listed.has(item.id))];
        }
        state.loadedAt = payload.at;
        if (meta.arg.afresh) {
          state.error = null;
        }
      })
      .addCase(fetchNewest.rejected, (state, { payload, meta }) => {
        // Looking for new ones runs by itself, and tries again soon.
        if (meta.arg.afresh) {
          state.error = { message: payload ?? unknownError, load: 'newest' };
        }
      })
      .addCase(fetchOlder.pending, (state) => {
        state.loadingOlder = true;
        state.error = null;
      })
      .addCase(fetchOlder.fulfilled, (state, { payload, meta }) => {
        state.loadingOlder = false;
        // Unless the list has started over since.
        if (state.items?.at(-1)?.id === meta.arg) {
          state.items.push(...payload.items);
          state.more = payload.more;
        }
      })
      .addCase(fetchOlder.rejected, (state, { payload }) => {
        state.loadingOlder = false;
        state.error = { message: payload ?? unknownError, load: 'older' };
      })
      .addCase(markRead.pending, (state, { meta }) => {
        const ids = new Set(meta.arg);
        for (const item of state.items ?? []) {
          if (ids.has(item.id) && !item.read) {
            item.read = true;
            state.unread = Math.max(0, state.unread - 1);
          }
        }
      })
      .addCase(markAllRead.fulfilled, (state) => {
        state.items?.forEach((item) => {
          item.read = true;
        });
        state.error = null;
      })
      .addCase(markAllRead.rejected, (state, { payload }) => {
        state.error = { message: payload ?? unknownError, load: null };
      });
    for (const thunk of [countUnread, fetchNewest, fetchOlder, markRead, markAllRead]) {
      builder
        .addMatcher(thunk.pending.match, (state, { meta }) => {
          state.latest = meta.requestId;
        })
        .addMatcher(thunk.fulfilled.match, (state, { payload, meta }) => {
          if (state.latest === meta.requestId) {
            state.unread = typeof payload === 'number' ? payload : payload.unread;
          }
        });
    }
  },
});

export const notificationsReducer = notificationsSlice.reducer;
