import { minTextHeight, type DashboardChart, type DashboardText } from './dashboardSlice';

/** A chart or text, as the grid lays it out. */
export type Item = ReturnType<typeof makeChartItem> | ReturnType<typeof makeTextItem>;

const makeChartItem = (chart: DashboardChart) => ({ kind: 'chart' as const, id: chart.id, place: chart.place, chart });
const makeTextItem = (text: DashboardText) => ({
  kind: 'text' as const,
  id: text.id,
  place: text.place,
  minHeight: minTextHeight,
  text,
});

/** Makes one thing from another only once, so an unchanged chart or text stays the same item on the grid. */
function once<From extends object, To>(make: (from: From) => To): (from: From) => To {
  const made = new WeakMap<From, To>();
  return (from) => {
    let to = made.get(from);
    if (to === undefined) {
      to = make(from);
      made.set(from, to);
    }
    return to;
  };
}
export const chartItem = once(makeChartItem);
export const textItem = once(makeTextItem);
