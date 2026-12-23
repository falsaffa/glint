import {
  BarLineChartIcon,
  ChartIcon,
  FunnelChartIcon,
  MatrixChartIcon,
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
  funnel: FunnelChartIcon,
  table: TableChartIcon,
  matrix: MatrixChartIcon,
};

/** The icon for a chart config's type, or a general one if it isn't known. */
export const chartIconOf = (type = '') => chartIcons[type] ?? ChartIcon;
