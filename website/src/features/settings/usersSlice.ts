import { timestampDate } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type { Account as AccountMessage, Invitation as InvitationMessage } from '../../gen/glint/v1/settings_pb';
import { roleFromProto, type UserRole } from '../session/sessionSlice';

export interface Account {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  /** Milliseconds since 1970. */
  lastSignInAt: number | null;
  deactivated: boolean;
}

export interface Invitation {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: number | null;
  expiresAt: number | null;
  /** The admin who sent it, or empty if they're gone. */
  invitedBy: string;
  /** Whether its link had stopped working when the list loaded. */
  expired: boolean;
}

function toAccount(m: AccountMessage): Account {
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    role: roleFromProto(m.role),
    lastSignInAt: m.lastSignInAt ? timestampDate(m.lastSignInAt).getTime() : null,
    deactivated: m.deactivated,
  };
}

export function toInvitation(m: InvitationMessage, now = Date.now()): Invitation {
  const expiresAt = m.expiresAt ? timestampDate(m.expiresAt).getTime() : null;
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    role: roleFromProto(m.role),
    createdAt: m.createdAt ? timestampDate(m.createdAt).getTime() : null,
    expiresAt,
    invitedBy: m.invitedBy,
    expired: expiresAt !== null && expiresAt <= now,
  };
}

interface UsersState {
  /** Null until the first load. */
  users: Account[] | null;
  invitations: Invitation[];
  emailConfigured: boolean;
  invitationsConfigured: boolean;
  error: string | null;
}

const initialState: UsersState = {
  users: null,
  invitations: [],
  emailConfigured: false,
  invitationsConfigured: false,
  error: null,
};

export const fetchUsers = createAsyncThunk('users/fetch', async (_: void, api) => {
  try {
    const res = await settingsClient.listUsers({});
    return {
      users: res.users.map(toAccount),
      invitations: res.invitations.map((m) => toInvitation(m)),
      emailConfigured: res.emailConfigured,
      invitationsConfigured: res.invitationsConfigured,
    };
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

const usersSlice = createSlice({
  name: 'users',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchUsers.fulfilled, (_state, { payload }) => ({ ...payload, error: null }))
      .addCase(fetchUsers.rejected, (state, { payload }) => {
        state.error = payload as string;
      });
  },
});

export const usersReducer = usersSlice.reducer;
