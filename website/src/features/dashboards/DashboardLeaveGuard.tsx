import { LeaveGuard } from '../../components/LeaveGuard';
import { useAppDispatch, useAppStore, type RootState } from '../../store';
import { newChartStarted } from '../query/querySlice';
import { editCancelled, hasDashboardChanges } from './dashboardSlice';

/**
 * Asks before leaving a dashboard with unsaved changes. The dashboard's own
 * pages, such as its chart editor, keep the draft, so going to them isn't
 * leaving.
 */
export function DashboardLeaveGuard({
  dashboardId,
  alsoChanged = () => false,
  within = `/dashboards/${dashboardId}`,
  what = 'this dashboard',
}: {
  dashboardId: string;
  /** Other unsaved changes on the page, such as a chart in the editor. */
  alsoChanged?: (state: RootState) => boolean;
  /** Where going isn't leaving: the dashboard's own pages, which keep its draft. */
  within?: string;
  /** What the changes are to. */
  what?: string;
}) {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  return (
    <LeaveGuard
      unsaved={(state) => hasDashboardChanges(state.dashboard) || alsoChanged(state)}
      within={within}
      what={what}
      onLeave={() => {
        dispatch(editCancelled());
        if (store.getState().query.editing) {
          dispatch(newChartStarted());
        }
      }}
    />
  );
}
