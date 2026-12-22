import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { appClient } from '../../api/clients';

/** Asks whether an admin has turned AI apps on. */
export const fetchAppsEnabled = createAsyncThunk('apps/fetchEnabled', async () => {
  return (await appClient.getAppSetup({})).enabled;
});

const appsSlice = createSlice({
  name: 'apps',
  // Off until the server says otherwise, so the menu never offers what won't work.
  initialState: { enabled: false },
  reducers: {
    appsSwitched: (state, { payload }: PayloadAction<boolean>) => {
      state.enabled = payload;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(fetchAppsEnabled.fulfilled, (state, { payload }) => {
      state.enabled = payload;
    });
  },
});

export const { appsSwitched } = appsSlice.actions;
export const appsReducer = appsSlice.reducer;
