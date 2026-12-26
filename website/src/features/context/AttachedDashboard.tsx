import { Stack } from '@mantine/core';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { DashboardBox } from '../dashboards/DashboardBox';
import { DashboardFilterBar } from '../dashboards/DashboardFilterBar';
import { DashboardGrid } from '../dashboards/DashboardGrid';
import { dashboardReducer, dashboardValueChosen, keepFitting, type Dashboard, type DashboardState } from '../dashboards/dashboardSlice';
import { chartItem, textItem, type Item } from '../dashboards/items';
import { TextSection } from '../dashboards/TextSection';
import { valuesFromSearch, writeValuesToAddress } from '../filters/address';
import type { FilterChoice } from '../filters/value';
import { hiddenReason } from './attachments';
import { useChartRuns } from './useChartRuns';

/** A copy of a dashboard, as the open dashboard's own reducer keeps one. */
export const stateOf = (dashboard: Dashboard, editing: boolean): DashboardState => ({
  id: dashboard.id,
  opening: null,
  saved: dashboard,
  draft: editing ? dashboard : null,
  error: null,
  runs: {},
  values: {},
});

/** An entry's copy of a dashboard. Its filters' values are in the address, as a dashboard's are. */
export function AttachedDashboard({ dashboard }: { dashboard: Dashboard }) {
  const [values, setValues] = useState<Record<string, FilterChoice>>(() =>
    keepFitting(valuesFromSearch(window.location.search), dashboard.filters),
  );
  useEffect(() => writeValuesToAddress(values), [values]);
  const runs = useChartRuns(dashboard, values);
  const items = useMemo(() => [...dashboard.charts.map(chartItem), ...dashboard.texts.map(textItem)], [dashboard]);
  const draw = useCallback(
    (item: Item) =>
      item.kind === 'text' ? (
        <TextSection text={item.text} />
      ) : (
        <DashboardBox chart={item.chart} run={runs[item.id]} hidden={hiddenReason(item.chart)} />
      ),
    [runs],
  );
  return (
    <Stack>
      {/* They change nothing for someone who sees none of the charts. */}
      {dashboard.charts.some((chart) => !hiddenReason(chart)) && (
        <DashboardFilterBar
          dashboard={dashboard}
          values={values}
          dispatch={(action) => {
            if (dashboardValueChosen.match(action)) {
              setValues((now) => dashboardReducer({ ...stateOf(dashboard, false), values: now }, action).values);
            }
          }}
          textFrom="sql"
          editing={false}
          settingsFor={null}
          onSettingsFor={() => {}}
        />
      )}
      <DashboardGrid items={items} fitsContent={(item) => item.kind === 'text'}>
        {draw}
      </DashboardGrid>
    </Stack>
  );
}
