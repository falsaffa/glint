# Open a dashboard chart

Status: Draft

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
- Anyone who can see the dashboard can open its charts, Viewers included, and so can someone the dashboard was [shared with on its own](20261223074312-chart-and-dashboard-sharing.md).
- In edit mode, the title isn't a link, since the box is being moved. **Edit chart** in its menu works as it does now.
- Text sections have no title, and aren't opened.

### In the chart editor

It's the same editor as for a saved chart. Its name and description are the chart's title and description, and the back arrow says **Back to the dashboard**.

- **It opens as the dashboard showed it,** with the results the dashboard already has, so it doesn't run again until Run. If the dashboard's filters had values, the chart's linked Chart Filters start with those values, so the chart looks the same. They can be changed or cleared there.
- **The left panel opens on Visualization,** as for any chart that exists.
- **What can change follows the rules for any chart:**
  - Someone with Can query on its connection can change its SQL and run it.
  - Someone without Can query can change everything else: how it's drawn, its filter values, its title and description. Its SQL is read-only, as for a saved chart.
  - A Viewer of the dashboard can change it just as freely. They can't save it to the dashboard, but they can save it as a new chart.
- **Header buttons:**
  - **Save as a new chart…** for everyone. It's the primary button for someone who can't edit the dashboard.
  - **Save to the dashboard** for someone who can edit the dashboard. It's the primary button for them, and Save as a new chart… sits in its menu, as Save as… does for a saved chart.
  - Both are disabled until the query has run since the SQL last changed, as Save is for a saved chart.
- **Leaving with changes asks first,** as on the Query page.

### Save as a new chart

- It opens the same dialog as **Save as…** for a saved chart: a name, starting as the chart's title, a description, and a folder, starting in My Folder.
- The new chart gets the chart's database, SQL, chart config, and Chart Filters, with any values chosen for them as its own values. It's a saved chart like any other, from then on apart from the dashboard: changing one never changes the other.
- Saving needs Editor on the folder chosen, as for any new chart.
- Afterwards Glint shows the new chart at `/charts/{id}`, says "Chart saved", and its back arrow goes to its folder.

### Save to the dashboard

- It changes only this chart on the saved dashboard: its title, description, database, SQL, chart config, and Chart Filters. Its place on the grid, the dashboard's other charts and text, and the dashboard's filters stay as they are.
- Values chosen for its filters in the editor aren't saved into it. They were for looking, as they are on the dashboard.
- A dashboard filter linked to one of its Chart Filters stays linked if that Chart Filter is still there. If the SQL changed so that it's gone, the link goes too, and Glint says which dashboard filter lost it before saving.
- It saves at once, as a new version of the dashboard, says "Saved to the dashboard", and goes back to the dashboard, which runs the chart again.
- **If someone saved the dashboard since it was opened,** Save to the dashboard is refused, and Glint offers Save as a new chart instead, so that nothing is lost. That's the rule the dashboard's own Save has.
- **If someone is editing the dashboard in edit mode** and saves later, their save is refused in turn, because the version changed. They get the same choice they get today.

### Addresses and reloading

- `/dashboards/{id}/charts/{chart id}` is the chart's address in both cases. With the dashboard in edit mode in this tab, it's **Edit chart**, as now. Otherwise, including when opened from a link or reloaded, it's an opened chart. So it can be shared as a link.
- An address for a chart the dashboard no longer has says so, with a way back to the dashboard.

## Design

### API

- **`UpdateDashboardChart(dashboard_id, version, chart)`** saves one chart on a dashboard: its title, description, connection, SQL, config, and Chart Filters. It returns the dashboard's new version.
  - It needs Editor on the dashboard, through `internal/access`, as `UpdateDashboard` does.
  - It's refused if `version` isn't the dashboard's current version.
  - Changing the SQL or the connection needs Can query on the connection, as it does for `UpdateDashboard`.
  - It drops links from dashboard filters to Chart Filters the chart no longer has, in the same transaction.
  - It's open to AI apps, with an `mcp` option saying it changes one chart on a dashboard.
- **Save as a new chart** is `CreateChart`, as Save as… is today. A Viewer of the dashboard has already seen the chart's SQL, so it gives them nothing new.
- **Running it** works as now: unchanged, it runs through `RunDashboardChart`, which needs only access to the dashboard. Changed SQL runs through `RunQuery`, which needs Can query.

### Website

- `DashboardChartPage` has two modes: **editing**, when this tab has the dashboard's draft, as now, and **opened**, otherwise. Opened reads the chart from the saved dashboard, loading it if it isn't loaded.
- The header's buttons for opened mode sit in `SaveControls`, beside those for a saved chart, so the two read and behave alike.
- A dashboard's chosen filter values carry into the editor as the chart's own filter values, through the links the dashboard has.
- The title in `DashboardBox` becomes a link outside edit mode.

## Acceptance Criteria

- [ ] Outside edit mode, clicking a chart's title opens it in the chart editor, for Viewers and Editors, and for a dashboard shared on its own.
- [ ] It opens with the dashboard's results and its dashboard filter values, without running again.
- [ ] Someone without Can query on its connection can change everything but its SQL.
- [ ] Save as a new chart makes a saved chart in the folder chosen, with the chart as it is in the editor, and leaves the dashboard unchanged. Changing either afterwards doesn't change the other.
- [ ] Save to the dashboard is there only for someone who can edit the dashboard. It changes that chart alone, keeps its place and its filter links where it can, and says which links it drops.
- [ ] Save to the dashboard is refused if the dashboard was saved since it was opened, and Save as a new chart is offered.
- [ ] `UpdateDashboardChart` refuses someone who can't edit the dashboard, a stale version, and changed SQL without Can query. The test that calls every method with no access covers it.
- [ ] In edit mode, the title isn't a link, and Edit chart and Done work as before.
- [ ] Leaving the editor with changes asks first. Reloading it, or opening its address from a link, opens the chart.

## Build Order

1. **API:** `UpdateDashboardChart`, with its access checks, version check, and filter links, and its tests.
2. **Opening:** the title link, the opened mode of `DashboardChartPage`, loading the dashboard when it isn't loaded, and carrying the dashboard's filter values in.
3. **Saving:** Save as a new chart and Save to the dashboard, with the conflict, the dropped links, and the notifications.

## Decisions to Confirm

1. **Viewers can open a dashboard's charts, change them, and save them as their own.** I recommend yes: digging into a chart is most useful to people who can't change the dashboard. They've already seen its SQL, so saving it gives them nothing new.
2. **The dashboard's filter values carry into the editor,** so the chart opens as it looked. The other choice is to open the chart as saved, without them.
3. **Save to the dashboard saves at once,** as its own version of the dashboard, rather than putting the chart into a draft that still needs the dashboard's Save. Saving at once matches "edit and modify that specific chart". The cost is that it takes effect for everyone immediately.
4. **Save to the dashboard is refused when the dashboard was saved by someone else in between,** even if they changed a different chart. It's simpler and matches the dashboard's own Save. Refusing only when the same chart changed would refuse less often, but needs a version on each chart.
