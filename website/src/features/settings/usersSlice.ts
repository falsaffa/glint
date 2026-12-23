import { timestampDate } from '@bufbuild/protobuf/wkt';
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { settingsClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import type {
  Account as AccountMessage,
  Group as GroupMessage,
  GroupRef as GroupRefMessage,
  Invitation as InvitationMessage,
} from '../../gen/glint/v1/settings_pb';
import { roleFromProto, type UserRole } from '../session/sessionSlice';

export interface GroupRef {
  id: string;
  name: string;
}

export interface Group {
  id: string;
  name: string;
  /** The built-in group every user is in, which can't be changed. */
  everyone: boolean;
  memberCount: number;
}

const toRef = ({ id, name }: GroupRefMessage): GroupRef => ({ id, name });

export function toGroup(m: GroupMessage): Group {
  return { id: m.id, name: m.name, everyone: m.everyone, memberCount: m.memberCount };
}

export interface Account {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  /** Milliseconds since 1970. */
  lastSignInAt: number | null;
  deactivated: boolean;
  /** The groups they're in, other than Everyone. */
  groups: GroupRef[];
  /** Their ways in: how many passkeys, and identities at identity providers. */
  passkeys: number;
  identities: number;
  /** The issuers of their identities, oldest first. */
  identityIssuers: string[];
  /** The identity providers that can deactivate them through SCIM. */
  managedBy: string[];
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
  /** The groups they join on accepting it. */
  groups: GroupRef[];
}

export function toAccount(m: AccountMessage): Account {
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    role: roleFromProto(m.role),
    lastSignInAt: m.lastSignInAt ? timestampDate(m.lastSignInAt).getTime() : null,
    deactivated: m.deactivated,
    groups: m.groups.map(toRef),
    passkeys: m.passkeys,
    identities: m.identities,
    identityIssuers: [...m.identityIssuers],
    managedBy: [...m.managedBy],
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
    groups: m.groups.map(toRef),
  };
}

interface UsersState {
  /** Null until the first load. */
  users: Account[] | null;
  /** Everyone first, then the rest by name. Null until the first load. */
  groups: Group[] | null;
  groupsError: string | null;
  invitations: Invitation[];
  emailConfigured: boolean;
  error: string | null;
}

const initialState: UsersState = {
  users: null,
  groups: null,
  groupsError: null,
  invitations: [],
  emailConfigured: false,
  error: null,
};

export const fetchUsers = createAsyncThunk('users/fetch', async (_: void, api) => {
  try {
    const res = await settingsClient.listUsers({});
    return {
      users: res.users.map(toAccount),
      invitations: res.invitations.map((m) => toInvitation(m)),
      emailConfigured: res.emailConfigured,
    };
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

export const fetchGroups = createAsyncThunk('users/fetchGroups', async (_: void, api) => {
  try {
    const { groups } = await settingsClient.listGroups({});
    return groups.map(toGroup);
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
      .addCase(fetchUsers.fulfilled, (state, { payload }) => ({ ...state, ...payload, error: null }))
      .addCase(fetchUsers.rejected, (state, { payload }) => {
        state.error = payload as string;
      })
      .addCase(fetchGroups.fulfilled, (state, { payload }) => {
        state.groups = payload;
        state.groupsError = null;
      })
      .addCase(fetchGroups.rejected, (state, { payload }) => {
        state.groupsError = payload as string;
      });
  },
});

export const usersReducer = usersSlice.reducer;
