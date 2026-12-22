import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { folderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';
import { FolderAccess } from '../../gen/glint/v1/folder_pb';

/**
 * A user's access to a folder, from least to most. `none` means the folder is
 * shown only on the way to something inside it that's shared with them.
 */
export type Access = 'none' | 'viewer' | 'editor' | 'admin';

const ranks: Record<Access, number> = { none: 0, viewer: 1, editor: 2, admin: 3 };

export const accessFromProto = (access: FolderAccess): Access =>
  access === FolderAccess.ADMIN
    ? 'admin'
    : access === FolderAccess.EDITOR
      ? 'editor'
      : access === FolderAccess.VIEWER
        ? 'viewer'
        : 'none';

export const accessToProto = (access: Access): FolderAccess =>
  ({ none: FolderAccess.UNSPECIFIED, viewer: FolderAccess.VIEWER, editor: FolderAccess.EDITOR, admin: FolderAccess.ADMIN })[
    access
  ];

/** Whether access is at least a level. */
export const atLeast = (access: Access, level: Access) => ranks[access] >= ranks[level];

export const accessName: Record<Access, string> = { none: 'No access', viewer: 'Viewer', editor: 'Editor', admin: 'Admin' };

export interface Folder {
  id: string;
  name: string;
  /** Null at the top. */
  parentId: string | null;
  /** Whether it's in the user's own My Folder. */
  private: boolean;
  /** Whether it's the user's own My Folder. */
  myFolder: boolean;
  /** Whether it's someone else's My Folder, shared with the user, such as "Ada’s Folder". */
  sharedMyFolder: boolean;
  /** The user's access, after their role caps it. */
  access: Access;
}

interface FoldersState {
  /** Null until the first load. */
  items: Folder[] | null;
  /** Whether the user may create folders at the top level. */
  canCreateTopLevel: boolean;
  error: string | null;
}

const initialState: FoldersState = { items: null, canCreateTopLevel: false, error: null };

export const fetchFolders = createAsyncThunk('folders/fetch', async (_: void, api) => {
  try {
    const { folders, canCreateTopLevel } = await folderClient.listFolders({});
    return {
      canCreateTopLevel,
      items: folders.map(
        (folder): Folder => ({
          id: folder.id,
          name: folder.name,
          parentId: folder.parentId || null,
          private: folder.private,
          myFolder: folder.myFolder,
          sharedMyFolder: folder.sharedMyFolder,
          access: accessFromProto(folder.access),
        }),
      ),
    };
  } catch (error) {
    return api.rejectWithValue(errorMessage(error));
  }
});

const foldersSlice = createSlice({
  name: 'folders',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchFolders.fulfilled, (_state, { payload }) => ({ ...payload, error: null }))
      .addCase(fetchFolders.rejected, (state, { payload }) => {
        state.error = payload as string;
      });
  },
});

export const foldersReducer = foldersSlice.reducer;
