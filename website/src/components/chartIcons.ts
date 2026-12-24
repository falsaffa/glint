import {
  AbTestChartIcon,
  BarLineChartIcon,
  ChartIcon,
  DistributionChartIcon,
  FunnelChartIcon,
  MatrixChartIcon,
  NumberChartIcon,
  PieChartIcon,
  ScatterChartIcon,
  TableChartIcon,
  TreemapChartIcon,
} from './icons';

const chartIcons: Record<string, typeof ChartIcon> = {
  series: BarLineChartIcon,
  pie: PieChartIcon,
  treemap: TreemapChartIcon,
  scatter: ScatterChartIcon,
  distribution: DistributionChartIcon,
  funnel: FunnelChartIcon,
  'ab-test': AbTestChartIcon,
  table: TableChartIcon,
  matrix: MatrixChartIcon,
  number: NumberChartIcon,
};

/** The icon for a chart config's type, or a general one if it isn't known. */
export const chartIconOf = (type = '') => chartIcons[type] ?? ChartIcon;
