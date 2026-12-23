# Open a dashboard chart

Status: Built

## Goal

A chart on a dashboard is often where a question starts: "this is interesting, but what if it were by week, or only for the North?" Today the only way in is the dashboard's edit mode, which only Editors have, and whose **Edit chart** changes the dashboard's own copy.

Now anyone looking at a dashboard can click a chart's title to open it in the chart editor and work on it there: change its SQL, its filters, how it's drawn. When they're done, they choose what to keep:

- **Save as a new chart:** a saved chart of their own, in a folder, apart from the dashboard. The dashboard doesn't change.
- **Save to the dashboard:** the dashboard's chart changes, for everyone who sees the dashboard. Only someone who can edit the dashboard has this.

Or they keep nothing, and go back.

[Dashboards](006-dashboards.md) left "copying a chart back out of a dashboard as a saved chart" for later. Save as a new chart is that.

## Words

- **Opening** a dashboard chart: clicking its title while viewing the dashboard, outside edit mode. It opens the chart editor on its own, apart from any dashboard draft.
- **Edit chart** stays what it is in edit mode: changes go into the dashboard's draft, and nothing is saved until the dashboard is.

## Requirements

### On the dashboard

- Outside edit mode, each chart's title is a link to `/dashboards/{id}/charts/{chart id}`. It looks like the title does today, in the text's color, and is underlined on hover, so it reads as a title first.
- Anyone who can see the dashboard can open its charts, with Viewer access included, and so can someone the dashboard was [shared with on its own](20261223074312-chart-and-dashboard-sharing.md). The Viewer role is the exception: it never sees a chart's SQL, so the dashboard already shows it all there is, and its titles aren't links.
- In edit mode, the title isn't a link, since the box is being moved. **Edit chart** in its menu works as it does now.
- Text sections have no title, and aren't opened.

### In the chart editor

It's the same editor as for a saved chart. Its name and description are the chart's title and description, and the back arrow says **Back to the dashboard**.

- **It opens as the dashboard showed it,** with the results the dashboard already has, so it doesn't run again until Run. Opened from a link or a reload, the dashboard loads and the chart runs first.
- **While its SQL, database, and filters are as saved, it runs through the dashboard,** with values for its own filters, so changing their values needs no Can query. If the dashboard's filters had values, the chart's linked Chart Filters start with those values, so the chart looks the same. They can be changed or cleared there.
- **The left panel opens on Visualization,** as for any chart that exists.
- **What can change follows the rules for any chart:**
  - Someone with Can query on its connection can change its SQL and run it.
  - Someone without Can query can change everything else: how it's drawn, its filter values, its title and description. Its SQL is read-only, as for a saved chart.
  - Someone with only Viewer access to the dashboard, but the Editor role, can change it just as freely. They can't save it to the dashboard, but they can save it as a new chart.
  - Someone with the Viewer role never gets a chart's SQL, and can't make charts, so they have no link to the editor. A link to its address takes them back to the dashboard.
- **Header buttons:**
  - **Save as a new chart…** for everyone. It's the primary button for someone who can't edit the dashboard.
  - **Save to the dashboard** for someone who can edit the dashboard. It's the primary button for them, and Save as a new chart… sits in its menu, as Save as… does for a saved chart.
  - Both are disabled until the query has run since the SQL last changed, as Save is for a saved chart.
- **Leaving with changes asks first,** as on the Query page.

### Save as a new chart

- It opens the same dialog as **Save as…** for a saved chart: a name, starting as the chart's title, a description, and a folder, starting in My Folder.
- The new chart gets the chart's database, SQL, chart config, and Chart Filters. It opens with the values chosen for its filters, but a chart doesn't keep values, so next time it opens as its SQL says. It's a saved chart like any other, from then on apart from the dashboard: changing one never changes the other.
- Saving needs Editor on the folder chosen and Can query on the chart's database, as for any new chart, and as Save as… for a saved chart does. Without Can query, the button is disabled, and says why.
- Afterwards Glint shows the new chart at `/charts/{id}`, says "Chart saved", and its back arrow goes to its folder.

### Save to the dashboard

- It changes only this chart on the saved dashboard: its title, description, database, SQL, chart config, and Chart Filters. Its place on the grid, the dashboard's other charts and text, and the dashboard's filters stay as they are.
- Values chosen for its filters in the editor aren't saved into it. They were for looking, as they are on the dashboard.
- A dashboard filter linked to one of its Chart Filters stays linked if that Chart Filter is still there. If the SQL changed so that it's gone, the link goes too, and Glint says which dashboard filter lost it before saving.
- It saves at once, as a new version of the dashboard, says "Saved to the dashboard", and goes back to the dashboard, which runs the chart again.
- **The last save wins.** If someone else saved the dashboard, or this chart, since it was opened, Save to the dashboard still goes through, and this chart becomes what was saved last. Nothing asks first.
- **Unless the chart is gone.** If the dashboard no longer has this chart, because it was removed or the dashboard deleted, Save to the dashboard is refused. Glint says so, and offers Save as a new chart instead, so that nothing is lost.
- **Someone in edit mode** who saves the whole dashboard later is warned, as below.

### The dashboard's own Save

The dashboard's Save in edit mode replaces every chart at once. Until now, if someone else had saved the dashboard since it was opened, Save was refused, and only Save as… was offered. Now it warns, and the person decides:

- The dialog says: **Someone else saved this dashboard.** "Someone else made changes to this dashboard since you opened it. Saving yours will overwrite their changes. Do you want to continue?"
- **Save anyway** saves the dashboard as it is in the draft, over theirs. It's the primary button.
- **Save as…** saves the draft as a new dashboard instead, as now.
- **Cancel** goes back to edit mode, with the draft as it was.
- A save to one chart, from Save to the dashboard, counts as someone else's change here, so it's warned about too.

### Addresses and reloading

- `/dashboards/{id}/charts/{chart id}` is the chart's address in both cases. With the dashboard in edit mode in this tab, it's **Edit chart**, as now. Otherwise, including when opened from a link or reloaded, it's an opened chart. So it can be shared as a link.
- An address for a chart the dashboard no longer has says so, with a way back to the dashboard.

## Design

### API

- **`UpdateDashboardChart(dashboard_id, chart)`** saves one chart on a dashboard: its title, description, connection, SQL, config, and Chart Filters. It returns the dashboard's new version.
  - It needs Editor on the dashboard, through `internal/access`, as `UpdateDashboard` does.
  - It takes no version: the last save wins. It's refused, as not found, only if the dashboard doesn't have the chart.
  - Changing the SQL or the connection needs Can query on the connection, as it does for `UpdateDashboard`.
  - It drops links from dashboard filters to Chart Filters the chart no longer has, in the same transaction.
  - It's open to AI apps, with an `mcp` option saying it changes one chart on a dashboard.
- **`UpdateDashboard`** gets `overwrite`. Without it, a stale version is refused as now, so the website can warn. With it, the version isn't checked, and the save goes through. Its comment tells AI apps to set it only after the person has agreed to overwrite someone else's changes.
- **Save as a new chart** is `CreateChart`, as Save as… is today. Someone who can open the dashboard with the Editor role has already seen the chart's SQL, so it gives them nothing new.
- **Running it:** unchanged, it runs through `RunDashboardChart`, which needs only access to the dashboard. `RunDashboardChart` gets `chart_filters`, values for the chart's own filters by their ids, which take the place of the dashboard filters' values. Changed SQL runs through `RunQuery`, which needs Can query.

### Website

- `DashboardChartPage` has two modes: **editing**, when this tab has the dashboard's draft, as now, and **opened**, otherwise. Opened reads the chart from the saved dashboard, loading it if it isn't loaded.
- The header's buttons for opened mode sit in `SaveControls`, beside those for a saved chart, so the two read and behave alike.
- A dashboard's chosen filter values carry into the editor as the chart's own filter values, through the links the dashboard has.
- The title in `DashboardBox` becomes a link outside edit mode.

## Acceptance Criteria

- [x] Outside edit mode, clicking a chart's title opens it in the chart editor, for Viewers and Editors, and for a dashboard shared on its own.
- [x] It opens with the dashboard's results and its dashboard filter values, without running again.
- [x] Someone without Can query on its connection can change everything but its SQL.
- [x] Save as a new chart makes a saved chart in the folder chosen, with the chart as it is in the editor, and leaves the dashboard unchanged. Changing either afterwards doesn't change the other.
- [x] Save to the dashboard is there only for someone who can edit the dashboard. It changes that chart alone, keeps its place and its filter links where it can, and says which links it drops.
- [x] Save to the dashboard goes through even if the dashboard or the chart was saved since it was opened. The last save wins.
- [x] Save to the dashboard for a chart the dashboard no longer has is refused, says so, and offers Save as a new chart.
- [x] `UpdateDashboardChart` refuses someone who can't edit the dashboard, a chart the dashboard doesn't have, and changed SQL without Can query. The test that calls every method with no access covers it.
- [x] In edit mode, the title isn't a link, and Edit chart and Done work as before.
- [x] Saving a dashboard that someone else saved since it was opened warns that it will overwrite their changes. Save anyway saves over them, Save as… makes a new dashboard, and Cancel keeps the draft.
- [x] Leaving the editor with changes asks first. Reloading it, or opening its address from a link, opens the chart.

## Build Order

1. **API:** `UpdateDashboardChart`, with its access checks, the missing chart, and filter links, and `overwrite` on `UpdateDashboard`, with their tests.
2. **Opening:** the title link, the opened mode of `DashboardChartPage`, loading the dashboard when it isn't loaded, and carrying the dashboard's filter values in.
3. **Saving:** Save as a new chart and Save to the dashboard, with the conflict, the dropped links, and the notifications.

## Decisions

- **Viewers can open a dashboard's charts, change them, and save them as their own.** Digging into a chart is most useful to people who can't change the dashboard, and they've already seen its SQL. This is for people with Viewer access and the Editor role: the Viewer role never sees SQL, and can't make charts.
- **Save as a new chart needs Can query,** as every new chart does. Loosening that would let someone without it make charts on a database through dashboards.
- **The dashboard's filter values carry into the editor,** so the chart opens as it looked.
- **Save to the dashboard saves at once,** as its own version of the dashboard, rather than into a draft that still needs the dashboard's Save.
- **The last save to a chart wins.** Saving it to the dashboard is refused only when the dashboard no longer has the chart.
- **Saving a whole dashboard over someone else's changes warns, and then goes through** if the person says so. It's no longer refused.
