import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { folderClient } from '../../api/clients';
import { errorMessage } from '../../api/errors';

export interface Folder {
  id: string;
  name: string;
  /** Null at the top. */
  parentId: string | null;
  /** Whether it's in the user's My Folder, so only they can see it. */
  private: boolean;
  myFolder: boolean;
}

interface FoldersState {
  /** Null until the first load. */
  items: Folder[] | null;
  error: string | null;
}

const initialState: FoldersState = { items: null, error: null };

export const fetchFolders = createAsyncThunk('folders/fetch', async (_: void, api) => {
  try {
    const { folders } = await folderClient.listFolders({});
    return folders.map((folder): Folder => ({
      id: folder.id,
      name: folder.name,
      parentId: folder.parentId || null,
      private: folder.private,
      myFolder: folder.myFolder,
    }));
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
      .addCase(fetchFolders.fulfilled, (_state, { payload }) => ({ items: payload, error: null }))
      .addCase(fetchFolders.rejected, (state, { payload }) => {
        state.error = payload as string;
      });
  },
});

export const foldersReducer = foldersSlice.reducer;
