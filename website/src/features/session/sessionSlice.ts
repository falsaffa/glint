import { Code, ConnectError } from '@connectrpc/connect';
import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { sessionClient } from '../../api/clients';

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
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
      return user ? { id: user.id, email: user.email, name: user.name } : null;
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
