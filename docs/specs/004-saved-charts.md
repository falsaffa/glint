# 004: Folders and Saved Charts

Status: Built

## Goal

A user can save a chart, find it again in a folder, and change it later. Each user has a private **My Folder**. Everything else lives in folders the whole organization shares.

A **chart** here means what the Query page edits: a database connection, the SQL, and the chart config. Its results are never saved. They are fetched again each time the chart is opened.

## Scope

1. Folders: each user's My Folder, organization folders, and folders nested inside both.
2. Saving a chart with a name, an optional description, and a folder.
3. Changing a saved chart: **Save**, **Discard changes**, and **Save as…**.
4. Browsing folders and charts, and renaming, moving, and deleting them.
5. A blank home page, and a **Browse** button in the header.

### Not in this pass

- Permissions on folders. Every signed-in user can see and change every organization folder. My Folder is private to its owner. See "Later: permissions" for how permissions will work.
- Dashboards, sharing a link to a chart, and embedding
- Version history, a trash, and undeleting
- Search
- Saving a query without a chart. A saved chart always has a chart config, even if it was last viewed as a table.
- Admins seeing other users' My Folders

## Folders

```
Browse
├── My Folder                (yours alone)
│   └── Drafts
├── ─────────────
├── Finance                  (the organization's)
│   ├── Monthly close
│   └── Revenue
└── Marketing
```

- **My Folder:** every user has one, created when they first sign in. Only its owner can see it or anything in it, and the server checks this on every request. It can't be renamed, moved, or deleted.
- **Organization folders:** there's no single root. Anyone can create as many top-level folders as they like.
- **Nesting:** folders can be nested inside other folders, in My Folder or the organization's, to any depth.
- **Names:**
  - Folder names are unique among the folders next to them, ignoring case, so two folders can't look alike.
  - Chart names don't need to be unique.
  - Names are 1 to 100 characters, and descriptions are at most 1,000.
- **Moving:**
  - Folders and charts can move anywhere, including between My Folder and the organization's folders. Moving something out of My Folder shares it with everyone, so Glint asks first.
  - A folder can't move into itself or into a folder inside it.
- **Deleting:** a folder can only be deleted when it's empty. Deleting a chart is permanent, after a confirmation.

## Saving Charts

### Name and description

- The name and description sit at the top of the Query page, above the SQL. A new chart shows "Untitled chart".
- Clicking the name or description lets you edit it in place. Edits count as changes, like edits to the SQL or the chart, and are saved with **Save**.

### The Save button

The button sits at the top right of the Query page.

| The chart is | The button shows |
|---|---|
| New | **Save** |
| Saved, with no changes | **Saved**, disabled |
| Saved, with changes | **Save**, with a menu holding **Discard changes** and **Save as…** |

- **Save** on a new chart, and **Save as…**, open a dialog with:
  - the name, which is required
  - the description, which is optional
  - the folder, which defaults to My Folder for a new chart and to the original's folder for Save as…
- **Save as…** makes a completely new chart, and leaves the original as it was. The name starts as the original's name followed by "(copy)".
- **Save** on a saved chart replaces it, without a dialog.
- **Discard changes** returns everything to the saved version, after a confirmation.
- The **Save** button is disabled while the chart config has a mistake in it, such as broken JSON. A config that fits the format can be saved even if it doesn't fit the current results.

### Changes

- A chart has changes when its name, description, database, SQL, or chart config differs from the saved version. Running the query or switching between Table and Visualize isn't a change.
- Leaving the page or reloading it with changes asks for confirmation first.
- **Someone else saved first:** if another user saved the chart since you opened it, Save is refused, and Glint offers Save as… so that nothing is lost. Each save increments a version number, which Glint checks.

### Opening a chart

- A saved chart opens at `/charts/{id}`, on the Query page, and runs its query straight away, every time it's opened, even if it's still loaded from an earlier visit. Queries are read-only, so this is safe. Only the page that saving lands on doesn't run again, since its results are fresh.
- If its database connection was deleted, the chart opens without one. It asks for a database before it can run.
- `/query` starts a new, unsaved chart, as now.

## Pages

### Header

The header gets two changes:

- **Glint**, on the left, links to the home page.
- **Browse** is a new button, next to **Query**, **Connections**, and **Status**.

### Home

At `/`. What's on it is in [Home page](20261223152919-home-page.md). After signing in, Glint opens here instead of on the Query page.

### Browse

At `/browse`, and `/browse/{folder id}` for a folder.

- **Left:** the folder tree. My Folder comes first, then a divider, then the organization's folders in alphabetical order. Folders expand to show the ones inside them.
- **Right:** what's in the selected folder.
  - Its subfolders come first, then its charts.
  - Each chart shows its name, description, chart type, and who last changed it and when.
  - A path at the top, such as Finance › Revenue, links to each folder above.
- **Buttons:** they're [icons](../design-system/icon-buttons.md), each named by its tooltip: **Share…**, **New folder**, and a plus with a menu of what can be made in the folder: a chart, a dashboard, or a document. The header's **New** makes the same things in the same folder. A chart started this way suggests the folder when it's saved. With no Editor access to the folder, they're off and say why.
- **New folder** asks for a name and a location. The location starts as the selected folder, and can be changed to anywhere in My Folder or the organization, including the top of the organization's folders. A subtle **+** beside the Organization divider does the same, starting at the top of the organization's folders. Each folder and chart also has a menu with **Rename**, **Move…**, and **Delete**.
- **Dragging:** folders and charts can be dragged onto a folder, in the list, the tree, or the path at the top. Folders can also go on the Organization divider, for the top level. A move that changes who can see something asks first, as Move… does. My Folder can't be dragged, and a folder can't be dropped into itself.
- **Sorting:** clicking Name, Kind, or Last saved sorts by it, and clicking again reverses it. Folders stay above charts. Last saved starts with the newest.
- **Icons:** each row shows what it is: a folder, a bar and line chart, or a pie chart.
- With nothing selected, the right side shows My Folder.

## Design

### Glint database

One new migration.

| Table | Holds |
|---|---|
| `folders` | Name, parent folder (null at the top), owner (set throughout a personal tree, null for the organization's), whether it's someone's My Folder, created by, timestamps |
| `charts` | Folder, name, description, connection (null if it was deleted), SQL, chart config as `jsonb`, version, created by, updated by, timestamps |

- A unique index on parent and lowercased name keeps sibling folders apart, with a separate one for top-level folders, since their parent is null.
- A user has exactly one My Folder, which a unique index enforces.
- Every folder in a personal tree has the same owner as its My Folder. That makes checking access one comparison, and moving a folder updates the owner of everything inside it.
- `charts.folder_id` refuses to delete a folder that isn't empty. `charts.connection_id` is set to null when a connection is deleted. The connections page warns how many charts use a connection before it's deleted.

### API (ConnectRPC)

| Service | Methods |
|---|---|
| `FolderService` | `ListFolders`, `CreateFolder`, `RenameFolder`, `MoveFolder`, `DeleteFolder` |
| `ChartService` | `GetChart`, `ListCharts` (in a folder), `CreateChart`, `UpdateChart`, `RenameChart`, `MoveChart`, `DeleteChart`, `CountCharts` (for a connection) |

- `ListFolders` returns every folder the user can see, in one flat list with parent IDs. The website builds the tree. An organization has hundreds of folders at most.
- `UpdateChart` takes the version it started from, and fails if the chart has moved on. `RenameChart` also counts as a save, so it moves the version on too. `MoveChart` doesn't change what's in the chart, so it doesn't.
- `CountCharts` counts every chart that uses a connection, private ones included, for the warning before deleting it. It returns only a number.
- Every method checks access through one function, `folders.CanAccess`, so that permissions can be added there later.
- The server checks only the outline of a chart config: that it's a JSON object of at most 256 KB, with a `version` the server knows. It adds no new dependency for this. The website checks the config in full before saving, and opens a config with problems by showing them at their fields, as the JSON editor does now. A full check on the server can come when AI or other programs write configs.

### Older charts

Charts saved by an older release of Glint must keep working in newer ones.

- **Versions:** every config has a `version`. Once charts can be saved, a released version never changes in a way that breaks configs written for it.
  - Changes that leave old configs valid, such as a new optional setting or a new chart type, keep the version.
  - Any other change gets the next version, with a function that upgrades a config from the version before. These live in `website/src/charts/upgrade.ts`.
- **Opening** a chart upgrades its config one version at a time to the latest. **Saving** stores the latest version. Charts that nobody opens stay as they were, so a release never has to rewrite every chart.
- **The server** accepts every version from 1 to the latest. It refuses a version newer than it knows, which only happens after going back to an older release, so that an older Glint never damages a newer chart.
- **Published formats:** each version's JSON Schema stays in `schemas/`, such as `chart-config.v1.json`, even after a newer one exists.
- **Tests:** example configs for every version are kept as test files. Each must still upgrade and pass the latest format, so a change that breaks old charts fails the tests.

### What's stored

- The SQL and the chart config are stored. Results are never stored, as today.
- A config can hold a few values from the user's database, but only ones the user chose to label or color. For example, renaming the group "EU" to "Europe" stores `"names": { "EU": "Europe" }`. This is the same as writing `WHERE region = 'EU'` in the SQL, which is also stored.

### Website

- A `folders` feature with the Browse page and a folder picker, which the Save dialog reuses.
- The Query page gets the name, description, and Save button. The saved version is kept in the store beside the edited one, so changes and Discard need no request.
- The website uses a data router, which warning before leaving needs.
- Results remember which database they came from. Results from another database are dropped, rather than results being cleared on leaving the page, so saving a new chart keeps them.

## Later: permissions

Not built now, but the design leaves room for it:

- A permission set on a folder applies to everything inside it, including subfolders.
- A subfolder can grant more than its parent, but never less. For example, if Finance lets everyone view it, Finance › Payroll can't hide itself from anyone, but it can let more people edit it.
- So a user's access to a folder is the highest permission granted on it or on any folder above it.

## Acceptance Criteria

- [x] A user's My Folder exists after their first sign-in, and no other user can see it or anything in it, through the website or the API.
- [x] Organization folders can be created at the top level and nested to any depth. Sibling names can't repeat, ignoring case.
- [x] Browse shows My Folder first, then the organization's folders, with their nested folders.
- [x] A new chart has a Save button that asks for a name, an optional description, and a folder.
- [x] A saved chart with no changes shows Saved. After a change, Save replaces it, Discard changes restores it, and Save as… makes a new chart and leaves the original unchanged.
- [x] The name and description are visible and editable on the Query page.
- [x] Opening a saved chart runs its query and draws the chart as it was saved.
- [x] Saving over a chart that someone else saved since it was opened is refused, and Save as… is offered.
- [x] Leaving the page with changes asks for confirmation.
- [x] Folders and charts can be renamed, moved, and deleted. A folder can't move into itself, and only empty folders can be deleted.
- [x] Deleting a connection keeps its charts, which then ask for a database.
- [x] The server refuses a chart config that isn't an object, is too large, or has an unknown version.
- [x] A config saved with an older version opens, upgrades, and saves as the latest version. (Version 1 is the only one so far. The upgrade path and its version 1 fixtures are in place for the first change.)
- [x] No query results are written to the Glint database.
- [x] The home page exists and is where Glint opens after signing in, and the header has a Browse button.

Folder access, moves, versions, and config checks are covered by integration tests against a real Postgres. The pages are checked in a real browser.

## Build Order

1. **Folders:** migration, My Folder on first sign-in, `FolderService`, the home page, the header, and the Browse page with its folder actions.
2. **Saving charts:** `ChartService`, the name and description, the Save button and dialog, Discard changes, Save as…, opening charts, and chart actions on the Browse page.
