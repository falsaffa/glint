import { useAppDispatch } from '../../store';
import { PickItemDialog } from '../folders/PickItemDialog';
import { copySavedChart } from './dashboardSlice';
import type { GridBox } from './layout';

/**
 * Picks a saved chart to copy into the dashboard. The copy is the dashboard's
 * own: changing it, or the saved chart, never changes the other. It goes in the
 * given box of the grid, or at the bottom.
 */
export function CopyChartDialog({ box, onClose }: { box: GridBox | null; onClose: () => void }) {
  const dispatch = useAppDispatch();
  return (
    <PickItemDialog
      kind="chart"
      title="Copy a saved chart"
      about="The dashboard gets its own copy, with its filters. Changing it won’t change the saved chart."
      onPick={async (chartId) => {
        const action = await dispatch(copySavedChart({ chartId, box }));
        return copySavedChart.rejected.match(action) ? (action.payload ?? 'The chart couldn’t be copied.') : null;
      }}
      onClose={onClose}
    />
  );
}
