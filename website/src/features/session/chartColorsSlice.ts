import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { chartClient } from '../../api/clients';
import { colorsFrom, glintColors, type ChartColors } from '../../charts/theme';

/** Asks for the organization's chart colors. */
export const fetchChartColors = createAsyncThunk('chartColors/fetch', async () =>
  colorsFrom((await chartClient.getChartColors({})).colors),
);

const chartColorsSlice = createSlice({
  name: 'chartColors',
  // Pages wait until it's settled, so no chart is drawn in one color and then another.
  initialState: { settled: false, colors: glintColors },
  reducers: {
    chartColorsSaved: (state, { payload }: PayloadAction<ChartColors>) => {
      state.colors = payload;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchChartColors.fulfilled, (_state, { payload }) => ({ settled: true, colors: payload }))
      // Glint's colors do, rather than keeping people from their charts.
      .addCase(fetchChartColors.rejected, (state) => {
        state.settled = true;
      });
  },
});

export const { chartColorsSaved } = chartColorsSlice.actions;
export const chartColorsReducer = chartColorsSlice.reducer;
