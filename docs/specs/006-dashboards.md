# 006: Dashboards

Status: Built

## Goal

A user can put several charts on one page, arrange them on a grid, and open that page to see them all drawn with fresh results.

A dashboard **owns its charts**. A chart on a dashboard is a copy, not a link: copying a saved chart in takes its database, SQL, chart config, name, and description at that moment, and from then on the two are separate. Changing one never changes the other.

## Scope

1. Dashboards as items in folders, next to charts, on the Browse page.
2. A dashboard page that shows its charts on a 32-column grid, each with its title, description, and drawn chart.
3. An **Edit** mode, in which charts can be added, copied in, changed, moved, resized, and removed. Outside it the dashboard is fixed.
4. Saving a dashboard, with the same changes, conflicts, and leaving warnings as saved charts.

### Not in this pass

- Chart Filters on dashboards. A chart copied in keeps its SQL, so it runs for the period the SQL says, but its filters aren't copied and there's no filter bar. How dashboards use filters comes in its own spec.
- Text, headings, or images on a dashboard. Every box is a chart. Text comes in [Text on dashboards](20261223080649-dashboard-text.md).
- Sharing, embedding, and scheduled refreshes
- Copying a chart back out of a dashboard as a saved chart. [Open a dashboard chart](20261223140843-open-a-dashboard-chart.md) adds it.
- Tabs

## Words

- **Dashboard:** a named item in a folder, holding charts and their places on the grid.
- **Dashboard chart:** a chart that belongs to one dashboard: its title, description, database connection, SQL, and chart config, with its place on the grid. It isn't in any folder, and can't be opened on its own.
- **Saved chart:** a chart in a folder, as today.

## The Grid

- The grid is **32 columns** wide and has no limit on height. It started at 16; migration 00009 doubled every place, so charts kept their shape.
- A chart's place is its column, row, width, and height, all counted in grid boxes. Width is 4 to 32 boxes and height is 4 to 48.
- **Stretching:**
  - Columns divide the page's width, so the dashboard always fills the page.
  - A row's height follows a column's width, so charts keep their shape as the window changes. It stays between 16 and 32 pixels, so charts never get squat on a wide screen or tiny on a small one.
  - Charts float up: there are never empty rows above a chart. Moving or resizing a chart pushes the charts it would cover down, and the rest float back up.
  - Below 768 pixels wide, charts stack in one column, top to bottom and then left to right, each at its own height. The dashboard can't be edited there.
- Charts redraw at their new size whenever the grid changes, without running their queries again.

## Viewing

At `/dashboards/{id}`.

- The top shows the dashboard's name and description, and an **Edit** button.
- Each chart is a box with its title, its description below in smaller text, and the chart. A long description is cut to two lines, and shows in full on hover.
- Each chart runs its query when the dashboard opens, unless Glint still has its result from a short while ago. See [Cache dashboard results](20261225155221-cache-dashboard-results.md). Up to 4 run at once and the rest wait their turn, so a large dashboard doesn't flood the database. The server also [limits how many run at once](20261225143748-limit-database-queries.md) for everyone together.
- Each box shows its own state: loading, the chart, the error from its query, or "This chart's database connection was deleted." One chart failing doesn't stop the others.
- Pie charts in small boxes get a smaller pie, and their labels line up at the sides and are shortened to fit, so no label is cut off at the edge. The tooltip has the full text.
- A chart that comes back with no rows says so in its box.
- Nothing can be moved, resized, or changed. A **Refresh** button runs every chart again, whatever is kept, and beside it the dashboard says how old its results are.

## Editing

**Edit** puts the dashboard in edit mode. The header then shows **Save** and **Cancel**, and an **Add** menu, which also adds [text](20261223080649-dashboard-text.md).

### Arranging

- Each box has a drag handle in its header, to move it, and a handle in its bottom-right corner, to resize it. While dragging, a shadow shows where it will land, snapped to the grid.
- With the keyboard, a focused handle moves or resizes a box one grid box at a time with the arrow keys.
- Each box has a menu with **Edit chart**, **Duplicate**, and **Remove**. Remove takes effect at once, and Cancel brings it back.
- The chart being moved or resized takes the place it's dropped on. Charts it would cover move down, even ones above where it started, and then everything floats up.
- A duplicate goes at the bottom with "(copy)" after its title, and shows the original's results until the dashboard is opened again.

### Adding charts

- **Add › New chart** opens the chart editor for a new dashboard chart.
- **Add › Copy a saved chart** opens a picker with the folder tree and the charts in each folder. Choosing one copies it in.
- A new or copied chart goes at the bottom, at the left, 8 boxes wide and 6 high.
- A dashboard holds at most 50 charts.

### The chart editor

**Edit chart** and **New chart** open the Query page's editor at `/dashboards/{id}/charts/{chart id}`, so changing a chart works just as it does for a saved chart: the title and description at the top, the database, the SQL, and the chart editor.

- Instead of Save, the editor has **Done** and **Cancel**. Done puts the changes into the dashboard's draft and returns to it, still in edit mode. Nothing is saved until the dashboard is saved.
- The title is required, and starts as "Untitled chart". The description is optional.
- The Query page's filter bar and Filters panel don't show here.
- Done is disabled for the same reasons Save is on a saved chart, such as a mistake in the chart config, or a chart that hasn't run yet. It also waits until the query has run with the SQL and database as they are now, so the dashboard never shows results from older SQL.
- A chart opens in the editor with the results the dashboard already has, so it doesn't run again until Run.

### Saving

- **Save** saves the whole dashboard at once: its name, description, charts, and their places. Changes made in the chart editor are part of it.
- **Cancel** drops every change since Edit, after a confirmation if there are any.
- A dashboard has a version, like a saved chart. If someone else saved it since you opened it, Save warns that it will overwrite their changes, and offers **Save anyway** and **Save as…** a new dashboard. See [Open a dashboard chart](20261223140843-open-a-dashboard-chart.md), which changed this from refusing.
- Leaving or reloading the page with unsaved changes asks first. The draft survives going into the chart editor and back.

## Browse

- Dashboards appear in folders with charts, with their own icon, and Kind shows "Dashboard". They sort with charts, below folders.
- **Dashboard**, in the menu of the plus beside New folder and in the header's **New**, asks for a name and a folder, creates an empty dashboard, and opens it in edit mode.
- Dashboards can be renamed, moved, dragged, and deleted like charts. Deleting a dashboard deletes its charts, after a confirmation that says how many.
- **Save as…** for a dashboard copies all of its charts.

## Design

### Glint database

One new migration.

| Table | Holds |
|---|---|
| `dashboards` | Folder, name, description, version, created by, updated by, timestamps |
| `dashboard_charts` | Dashboard, title, description, connection (null if it was deleted), SQL, chart config as `jsonb`, column, row, width, and height, position in the list |

- `dashboards.folder_id` refuses to delete a folder that isn't empty, as charts do.
- `dashboard_charts.dashboard_id` cascades, so deleting a dashboard deletes its charts. `connection_id` is set to null when a connection is deleted.
- Check constraints keep places on the grid: column 0 to 31, width 4 to 32, column plus width at most 32, height 4 to 48, and the top row at most 20,000. The server also refuses charts that overlap.
- The connection warning before deleting a connection counts dashboard charts too.

### API (ConnectRPC)

| Service | Methods |
|---|---|
| `DashboardService` | `GetDashboard`, `CreateDashboard`, `UpdateDashboard`, `RenameDashboard`, `MoveDashboard`, `DeleteDashboard`, `RunDashboardChart` |

- `ListCharts` becomes the folder's contents: it returns the folder's dashboards beside its charts, each with how many charts it holds, so Browse makes one request per folder.
- `GetDashboard` returns the dashboard with all of its charts.
- `UpdateDashboard` takes the version it started from and the whole dashboard, with every chart and its place, and replaces it in one transaction. Charts keep their ids, so the website can tell them apart. A chart without an id is new. The server checks each config's outline, as for saved charts, and each place against the grid.
- `CreateDashboard` takes the same shape, which is also what Save as… sends.
- `RunDashboardChart(dashboard_id, chart_id)` runs a saved dashboard chart. The server reads the SQL itself, as `RunChart` does, so viewing a dashboard never sends SQL. A chart being changed in edit mode, which isn't saved yet, runs through `RunQuery` instead.
- Every method checks access through `folders.CanAccess` on the dashboard's folder. Copying a saved chart in also needs access to that chart, which the website already has, because it sends the copy in the dashboard.

### Website

- A `dashboards` feature with the dashboard page, the grid, the box, and the picker for copying a saved chart.
- **The grid is written in Glint** with pointer events and CSS grid, with no new dependency, since UI uses only Mantine. Layout rules, such as floating up and pushing down, are pure functions with their own tests.
- The dashboard draft lives in the store, beside the saved dashboard, as the Query page's state does. The chart editor reads its chart from the draft, and Done writes it back.
- Boxes draw through the chart engine's `Chart` component, so a dashboard chart looks the same as on the Query page.

### What's stored

The same as saved charts: SQL, chart configs, names, and places. Query results are never stored there, only [kept in memory for a while](20261225155221-cache-dashboard-results.md).

## Acceptance Criteria

- [x] Dashboards can be created, opened, renamed, moved, and deleted from Browse, and sort with charts.
- [x] A dashboard shows its charts on a 32-column grid that fills the page width and grows downward, each with its title, description, and drawn chart.
- [x] Rows keep charts in shape as the window changes size, and charts float up with no empty rows above them.
- [x] Each chart runs its query when the dashboard opens, through the server, with at most 4 at once, and one failing chart doesn't stop the others.
- [x] Outside edit mode nothing can be moved, resized, or changed.
- [x] In edit mode, charts can be moved and resized with the mouse and the keyboard, and snap to the grid. Moving one onto another pushes it down.
- [x] A new chart can be written in the chart editor and added to a dashboard.
- [x] A saved chart can be copied into a dashboard. Changing the copy doesn't change the saved chart, and changing the saved chart doesn't change the copy.
- [x] Save saves the whole dashboard. Cancel drops the changes. Saving over someone else's newer save is refused, and Save as… is offered.
- [x] Leaving with unsaved changes asks first, and the draft survives the chart editor.
- [x] Viewing a dashboard sends no SQL. `RunDashboardChart` runs the stored chart, and refuses a chart from another dashboard.
- [x] The server refuses places off the grid, more than 50 charts, and chart configs that fail the outline check.
- [x] Deleting a dashboard deletes its charts. Deleting a connection keeps them, and they ask for a database.
- [x] No query results are written to the Glint database.

Access, saving, versions, and place checks are covered by integration tests against a real Postgres. The layout rules have unit tests. The pages are checked in a real browser.

## Build Order

1. **Storing dashboards:** the migration, `DashboardService` with `RunDashboardChart`, folder contents in `ListCharts`, and the connection warning count.
2. **Viewing:** the dashboard page, the grid with stretching and stacking, boxes that run and draw their charts, Refresh, and dashboards on the Browse page, with New dashboard.
3. **Arranging:** edit mode, moving and resizing with the mouse and keyboard, removing and duplicating, Save, Cancel, Save as…, and the leaving warning.
4. **Charts in dashboards:** New chart and Edit chart in the chart editor, with Done, and copying a saved chart in.

## Decisions to Confirm

- **The grid is hand-written, with no library.** The usual choice, `react-grid-layout`, would be quicker to build but breaks the rule that UI uses only Mantine. Writing it is about a step's work, and keeps the rule.
- **Smart stretching** means rows sized from the column width (16 to 32 pixels), charts floating up, and stacking below 768 pixels. Alternatively, rows could be a fixed height, or the last row of charts could stretch to fill the window.
- **A dashboard is saved all at once,** with Save and Cancel, rather than each move saving straight away. This matches saved charts and lets Cancel undo a rearrangement.
- **Dashboard charts are edited in the Query page's editor,** on their own address, rather than in a dialog over the dashboard. The editor needs the whole page's width.
