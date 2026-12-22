import { Code, ConnectError } from '@connectrpc/connect';
import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { sessionClient } from '../../api/clients';
import { Role } from '../../gen/glint/v1/session_pb';

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  /** The most the user can ever do. The server decides; pages only hide what it would refuse. */
  role: UserRole;
}

export function roleFromProto(role: Role): UserRole {
  return role === Role.ADMIN ? 'admin' : role === Role.EDITOR ? 'editor' : 'viewer';
}

export function roleToProto(role: UserRole): Role {
  return role === 'admin' ? Role.ADMIN : role === 'editor' ? Role.EDITOR : Role.VIEWER;
}

type SessionState =
  | { phase: 'loading' }
  | { phase: 'signedOut' }
  | { phase: 'failed' }
  | { phase: 'signedIn'; user: CurrentUser; signOutFailed: boolean };

/** Resolves to null when nobody is signed in. */
export const fetchCurrentUser = createAsyncThunk(
  'session/fetchCurrentUser',
  async (): Promise<CurrentUser | null> => {
    try {
      const { user } = await sessionClient.getCurrentUser({});
      return user ? { id: user.id, email: user.email, name: user.name, role: roleFromProto(user.role) } : null;
    } catch (error) {
      if (ConnectError.from(error).code === Code.Unauthenticated) {
        return null;
      }
      throw error;
    }
  },
);

export const signOut = createAsyncThunk('session/signOut', async () => {
  await sessionClient.signOut({});
});

const signedOut = (): SessionState => ({ phase: 'signedOut' });

const sessionSlice = createSlice({
  name: 'session',
  initialState: { phase: 'loading' } as SessionState,
  reducers: { sessionEnded: signedOut },
  extraReducers: (builder) => {
    builder
      .addCase(fetchCurrentUser.pending, (): SessionState => ({ phase: 'loading' }))
      .addCase(
        fetchCurrentUser.fulfilled,
        (_state, { payload }: PayloadAction<CurrentUser | null>): SessionState =>
          payload ? { phase: 'signedIn', user: payload, signOutFailed: false } : signedOut(),
      )
      .addCase(fetchCurrentUser.rejected, (): SessionState => ({ phase: 'failed' }))
      .addCase(signOut.fulfilled, signedOut)
      .addCase(signOut.rejected, (state) => {
        // An expired session has already moved us to signedOut.
        if (state.phase === 'signedIn') {
          state.signOutFailed = true;
        }
      });
  },
});

export const { sessionEnded } = sessionSlice.actions;
export const sessionReducer = sessionSlice.reducer;
