import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';

import { statusClient } from '../../api/clients';

interface StatusState {
  phase: 'loading' | 'loaded' | 'failed';
  databaseOk: boolean;
  queueOk: boolean;
}

const initialState: StatusState = { phase: 'loading', databaseOk: false, queueOk: false };

export const fetchStatus = createAsyncThunk('status/fetch', async () => {
  const { databaseOk, queueOk } = await statusClient.getStatus({});
  return { databaseOk, queueOk };
});

const statusSlice = createSlice({
  name: 'status',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchStatus.pending, (state) => {
        state.phase = 'loading';
      })
      .addCase(fetchStatus.fulfilled, (_state, action) => ({ phase: 'loaded', ...action.payload }))
      .addCase(fetchStatus.rejected, (state) => {
        state.phase = 'failed';
      });
  },
});

export const statusReducer = statusSlice.reducer;
