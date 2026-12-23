# Sharing a Chart or Dashboard

Status: Built

## Goal

Today a chart or dashboard takes its access from its folder (spec 009), so the only way to show someone one chart is to share the whole folder. This spec lets people share a single chart or dashboard, as **Viewer** or **Editor**, and gives everyone a **Shared with me** list, so what's shared with them is easy to find.

## Words

- An **item** is a chart or a dashboard.
- An **item grant** gives a user or a group **Viewer** or **Editor** on one item. There's no Admin on an item.
- A user's **access to an item** is the higher of their access to its folder and any item grant to them, their groups, or Everyone, capped by their role, as in spec 009. Folder Admin counts as Editor here.

## Requirements

### Levels

| | Viewer | Editor |
|---|---|---|
| Open it, change its filter values, refresh it, see its results | ✓ | ✓ |
| See SQL (Editor and Admin roles only, as in spec 009) | ✓ | ✓ |
| Change it: a chart's SQL, chart settings, name, and description; a dashboard's name, description, layout, filters, and charts | | ✓ |
| Share it, up to their own level | ✓ | ✓ |
| Bookmark it | ✓ | ✓ |
| Copy it, given Editor on where the copy goes | ✓ | ✓ |

- An item grant never lets someone **move or delete** the item. Those still need Editor on its folder, as today.
- An item grant only adds access. It never lowers what the folder gives.
- A role is still a ceiling: a Viewer granted Editor on an item can only view it.
- Changing SQL still needs **Can query** on the connection. Without it, an item Editor can change everything else, and the SQL is read-only, as in spec 009.
- Grants go with the item. Moving it keeps its grants, and deleting it deletes them.
- A dashboard owns its charts (spec 006), so access to a dashboard is access to the charts on it. Charts on a dashboard aren't shared on their own.

### Actions

| Action | Needs |
|---|---|
| Open, view, or bookmark an item | Viewer on the item |
| Change an item | Editor on the item |
| Share an item | Viewer on the item, and only up to the user's own level |
| Move an item | Editor on both folders, as today |
| Delete an item | Editor on its folder, as today |

### Who can share, and at what level

Anyone who can open an item can share it, up to the access they have to it:

- Viewer on a folder: they can share its charts and dashboards as Viewer.
- Granted Editor on a chart, with no access to its folder: they can share the chart as Viewer or Editor.
- Editor or Admin on the folder: they can share as Viewer or Editor.

Their role caps them first, so a Viewer role can only share as Viewer.

Changing grants follows the same limit. A user can add a grant, raise one to their own level, lower one, or remove one, only where the grant is at or below their own level. A Viewer can't remove an Editor's grant.

Folder sharing is unchanged: it still needs Admin on the folder.

### Share…

- Share… shows in an item's ⋯ menu in Browse, and beside its name when it's open, for anyone who can open it.
- It's the same dialog as a folder's Share…: a search box for users and groups, a level, and **Add**, then the item's own grants, each with a level and a remove button.
- Only levels up to the user's own are offered. Grants above their level show, but can't be changed or removed.
- **From its folder:** the people and groups who already have access through the folder, which can't be lowered here. A level below what they get from the folder isn't offered.
- A note beside anyone whose role caps them lower, as for folders.
- **Save** with changes says so at the top of the page: "Chart shared" or "Dashboard shared", or "Sharing changed" when access only went down or away. Without changes it just closes.

### Shared with me

- Browse's sidebar gets **Shared with me** right under My Folder, for every user, Viewers included.
- It lists the charts, dashboards, and folders shared with the user directly, or with a group they're in, newest share first. Each row has its icon, name, who shared it, and when.
- Grants to **Everyone** don't count: they'd make every organization folder "shared with me".
- A folder's grant only lists the folder itself, not everything inside it.
- Other people's My Folders that are shared with the user ("Ada's Folder") show here too, and stay in the sidebar tree as today.
- If the same thing is shared more than once, such as to the user and to one of their groups, it's listed once, at the newest share.
- When nothing is shared, it says so: "Nothing has been shared with you yet."

### An item shared on its own

When someone has access to an item but not to its folder:

- Browse doesn't show the item's folder, or anything about it. The item is reached from Shared with me, a bookmark, or a link.
- The back arrow beside its name goes to **Shared with me**, labeled "Back to Shared with me". A chart opened from a dashboard still goes back to the dashboard.
- Bookmarks list it without a folder.
- Anywhere its folder's name would show, it doesn't.
- Search finds it, without a folder path.

## Design

### Glint database

| Change | What |
|---|---|
| `chart_grants` | Chart, either a user or a group, a level (1 Viewer or 2 Editor), who granted it, and when |
| `dashboard_grants` | The same, for a dashboard |
| `folder_grants` | Adds `granted_by`, empty for grants made before this |

- As for folders, each grant names a user or a group, never both, and a user or group appears at most once on each item.
- Raising or lowering an existing grant keeps its date. Only a new grant moves something up Shared with me.
- Items are deleted with their grants, by `ON DELETE CASCADE`. So are grants by or to a deleted user, except that `granted_by` is set to null.

### Checking access

- `internal/access` still answers every question, and is the only package that reads the grant tables.
- `access.Chart` and `access.Dashboard` return the higher of the folder level, capped at Editor, and the best grant on the item to the user, their groups, or Everyone, capped by role. The access checks in `internal/charts` and `internal/dashboards` use them, including `RunDashboardChart` and a dashboard's filter values.
- Moving and deleting keep checking the folder.
- Setting an item's grants checks each change against the user's own level on the item, in one transaction.

### API

- `ChartService.GetChartGrants` and `SetChartGrants`, and `DashboardService.GetDashboardGrants` and `SetDashboardGrants`, for anyone who can open the item. `Get` also returns who has access through the folder, and the highest level the caller may grant. `Set` is hidden from AI apps, like `SetFolderGrants`: only people decide who has access.
- `GetChart` and `GetDashboard` return `access`, the caller's access to the item, and add `folder_access`. The folder's ID and name are left out when `folder_access` is none.
- `PreviewMove` counts item grants too, so moving an item says who gains or loses access.
- `ListShared`, on `FolderService`, returns Shared with me: each chart, dashboard, or folder, who shared it, and when, newest first. AI apps can call it, so they can find what's been shared with the person they act for.

### Website

- **Shared with me** sits in Browse's sidebar under My Folder, and has its own address, `/browse/shared`.
- Share… for items reuses `ShareDialog`, offering Viewer and Editor, up to the user's own level.
- The chart and dashboard pages decide what to show from the item's access, not the folder's.

## Acceptance Criteria

- [x] Anyone who can open a chart or dashboard can share it with users and groups, up to their own level, and sees who has access through the folder.
- [x] Nobody can grant, raise, lower, or remove a grant above their own level. The API refuses it too.
- [x] Someone granted Viewer on an item, with no access to its folder, can open it, change its filters, bookmark it, and share it as Viewer. They can't change, move, or delete it.
- [x] Someone granted Editor on an item can change it and share it as Editor, but not move or delete it.
- [x] A Viewer role granted Editor on an item can only view it, and only share it as Viewer.
- [x] An item Editor without Can query on a connection can't change SQL.
- [x] Someone with only a dashboard can see and run every chart on it.
- [x] An item shared on its own never shows its folder: in Browse, on its page, in bookmarks, in search, or from the API. Search finds it.
- [x] Shared with me lists charts, dashboards, and folders shared with the user or their groups, newest first, without Everyone's grants, and each thing once.
- [x] Moving an item keeps its grants and says who gains or loses access. Deleting it deletes them.
- [x] Every chart and dashboard method checks access through `internal/access`. The test that calls every method with no access still passes, and now also covers item grants at each level.

## Testing

Table tests against a real Postgres for `access.Chart` and `access.Dashboard`: each role, folder access and item grants on their own and together, groups, and Everyone. Table tests for who may set which grant. A test for Shared with me's order and what it leaves out. The pages are checked in a real browser as someone who only has a chart, and someone who only has a dashboard.

## Build Order

1. **Chart grants:** the table, `access.Chart`, the checks in `internal/charts`, the grant methods with the share-up-to-your-level rule, and `PreviewMove`.
2. **Dashboard grants:** the same for dashboards, including the charts on them.
3. **Share… on charts and dashboards,** and their pages and bookmarks for an item shared on its own.
4. **Shared with me:** `granted_by`, `ListShared`, and the sidebar item.

## Decisions

1. Deleting an item still needs Editor on its folder. An item grant never allows it.
2. Anyone who can open an item can share it, up to their own access to it. Sharing folders still needs folder Admin.
3. Dashboards can be shared on their own, like charts.

## Later

- Telling people when something is shared with them, by email or in Glint. Notifications get their own spec.
- Links anyone in the organization can open.
