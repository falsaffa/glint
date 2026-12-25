# Cache dashboard results

Status: Built

## Goal

When several people open a dashboard at about the same time, Glint asks the customer's database once, and everyone gets that answer. An admin chooses how long answers are kept, a dashboard can choose its own time or none, and anyone looking at one can ask for fresh results.

This is for dashboards only. They hold many charts, are opened by many people, and mostly report on something rather than explore it.

## Today

- Every opening of a dashboard runs every chart's query again, for each person.
- [Queries at once](20261225143748-limit-database-queries.md) protects the database by making people wait. It doesn't make the same question cheaper to ask twice.
- **Refresh** on a dashboard already runs every chart again.

Three people open a dashboard of 20 charts at the same moment, each query takes half a second, and 8 run at once. Worked out, not measured:

| | Queries | The last chart is there after |
|---|---|---|
| Today | 60 | 4 seconds |
| With this | 20 | 2.5 seconds |
| A fourth person, 5 minutes later | 0 | About as long as the page takes to load |

## Words

- A **kept result** is a chart's answer from the database, with the time its query started.
- Its **age** is the time since then.

## Requirements

### What's kept

- Each chart's result is kept on its own, for each set of filter values. Choosing "North" doesn't reuse what was kept for "South".
- A result is used only if it would answer the same question. It isn't used after the chart's SQL or database, or the connection's settings, change.
- **Only its age ends it, never the clock.** People are in different time zones, so there's no one midnight. A result for "Today" from late last night can still show this morning, if the time chosen is that long. The dashboard says how old it is, and Refresh is there.
- Changing how a chart is drawn, its title, or its place keeps its result.
- Errors and cancelled queries are never kept. A result with no rows is, and so is one that was cut short by the row limit, which still says so.

### Asking at the same moment

- If a chart's query is already running or waiting its turn, others who need the same result wait for it instead of starting their own.
- The query is cancelled only when everyone waiting for it has left.
- If it fails, everyone waiting sees the error, and the next opening tries again.
- Its place in line is that of whoever asked first.

### Who can see a kept result

Whoever can open the dashboard, as now. Glint checks access before it looks for a kept result, every time, so taking someone's access away works at once. Everyone who can open a dashboard already gets the same rows, since its queries run as the connection's user, not as the person.

### How long

- The default is **15 minutes**, for Glints that already exist too. An admin can choose from 1 minute to 24 hours, or not to keep results.
- A dashboard uses the default unless an Editor gives it its own time.
- A result's age is compared with the time chosen now, so choosing a shorter time counts from the next opening.

In **Settings › General**, for admins:

> **Dashboards**
> ☑ Keep results for a while
> People who open a dashboard within this time see the same results, without asking the database again. They can always refresh it, and a dashboard can have a time of its own.
> `15` `minutes ▾` **Save**

### A dashboard's settings

A **Settings** button beside Refresh, for people who can edit the dashboard, opens a dialog:

> **Keep results**
> ◉ As Glint does, 15 minutes
> ○ For a time of its own: `6` `hours ▾`
> ○ Don't keep them. Every opening asks the database.

- It saves at once, apart from edit mode. It isn't a change to what's on the dashboard, so someone editing it isn't warned that it changed.
- **Save as…** copies the setting to the new dashboard.
- It's a dialog because there's one setting. It becomes a page when there's more to put in it.

### Refresh

- **Refresh** always asks the database, for every chart, with the filter values chosen now. Anyone who can open the dashboard can use it, as today.
- What comes back replaces the kept results, so everyone who opens the dashboard next gets it too.
- It never settles for a query that was already running, which may have read the data before it changed.
- If a chart's query fails, that chart shows the error, and the older result stays for others until its time is up.

### Saying how old results are

- Beside Refresh, the dashboard says **Results from 12 minutes ago**. It's the oldest of the charts shown. Hovering gives the exact times, and how long results are kept.
- Charts on one dashboard can have different ages, such as after a filter changes only some of them. Refresh brings them together.
- It's shown for dashboards that don't keep results too, since a page left open gets old.

### Everywhere else

| Where | Kept results |
|---|---|
| Opening a dashboard's chart in the chart editor | Used. **Run** always asks the database |
| AI apps, running or showing a dashboard's chart | Used. The answer says when its query ran, and the app can ask for a fresh one |
| Saved charts, the Query page, and metrics | Never. They always ask the database |

### Audit log

While **Record every query** is on, an answer from a kept result is recorded as a query is, with the person, SQL, filter values, and number of rows. The entry says that the result was kept, and from when. Without this, the log couldn't answer "what did they see?" for anyone but the first to open a dashboard.

Changes to both settings are recorded, with what they were before.

## Keeping customers' data

The rule in `CLAUDE.md` says never to store rows from a customer's database. What it's for is that Glint isn't a data warehouse, and shouldn't collect data without a reason. Speed is a reason. Removing the rule would also remove the question it makes everyone ask, so it changes to this:

> Glint isn't a data warehouse. Keep rows from a customer's database only for a purpose that helps the people using Glint, set out in a spec that says where they're kept and for how long, and never just because they pass through. So far that's one thing: dashboards' results, in memory, for at most 24 hours. See `docs/specs/20261225155221-cache-dashboard-results.md`. Never log rows, SQL, or filter values. The audit log keeps SQL and filter values, which can quote a row, in Glint's own database, and only while an Admin has **Record every query** on.

## Design

### Where results are kept

**In the server's memory.**

| | Memory | Glint's database |
|---|---|---|
| After Glint restarts | Every dashboard asks again, once | Still there |
| Customers' rows on disk and in backups | No | Yes, so they'd need encrypting and deleting |
| With several Glint servers | Each has its own | Shared |
| Work to build | Less | More |

Each customer runs one Glint server, and the queue for queries is in memory for the same reason. A restart costs one slower opening. That isn't worth having customers' rows in backups.

- At most 256 MB in all, set with `GLINT_CACHE_MAX_BYTES`. Past that, those used longest ago go first. `0` keeps nothing, whatever the settings say. One result is already at most 10 MB.
- A result is dropped within a minute of its time being up.
- Results are kept as the bytes of a `QueryResult`, so their size is known.

### Server

- `backend/internal/connections/kept.go`, beside `turns.go`. A kept result is looked for before the queue, so it takes no turn.
- `connections.Service` gets a second way to run a query, which takes the chart's ID, how long to keep the result, and whether to refresh. Only `dashboards.Service` uses it. `Run` stays as it is, for everything else.
- A result is found by the chart's ID, the connection's ID and when it was last changed, the SQL, and the filter values as they were chosen, before "last 7 days" becomes dates.
- A shared query runs apart from any one request, so the first person leaving doesn't cancel it for the rest.
- A result whose query started earlier never replaces one that started later.

### Glint database

| Table | New column |
|---|---|
| `settings` | `dashboard_cache_minutes`, 0 to 1440, 15 at first. 0 keeps nothing |
| `dashboards` | `cache_minutes`, 0 to 1440, or null for the default |
| `audit_queries` | `kept_from`, when the kept result's query ran, or null if the database was asked |

### API

- `RunDashboardChart` and `ShowDashboardChart` take `refresh`, and return `ran_at`. Their comments tell AI apps to say how old an answer is when that matters.
- `UpdateDashboardSettings` is new, needs Editor on the dashboard, and is open to AI apps. It's separate from `UpdateDashboard`, which replaces everything, so that an AI app that leaves the setting out can't reset it.
- `GetDashboard` returns the dashboard's setting and the default, since only admins can read Settings.
- `CreateDashboard` takes the setting, for Save as….
- `GetGeneral` and `UpdateGeneral` have the default.

## Not in this

- **Keeping saved charts' results.** The same design would work, if it's needed.
- **Running dashboards ahead of time,** such as each morning. The first person after the time is up still waits.
- **Keeping results until a set time,** such as 6:00, when a nightly import ends.
- **Refreshing an open page by itself.**
- **Keeping the lists of values that filters offer.**
- **Sharing a result between charts with the same SQL,** on one dashboard or several. Each chart asks for its own.

## Acceptance Criteria

- [x] 10 people opening a dashboard at once run each chart's query once, counted on the server.
- [x] Opening it again within the time runs nothing, even past midnight. After the time, it runs again.
- [x] Different filter values, changed SQL, and a changed connection each run the query again.
- [x] One person leaving doesn't cancel a query that others wait for. When all have left, it's cancelled.
- [x] Errors aren't kept.
- [x] Refresh asks the database for every chart, and the next person to open the dashboard gets what it returned.
- [x] Someone who lost access to a dashboard can't get its kept results.
- [x] An admin can change the default or turn it off, and it counts from the next opening.
- [x] An Editor can give a dashboard its own time, or none. Viewers can't, and don't see the button.
- [x] The dashboard says how old its results are, and so does the answer an AI app gets.
- [x] Saved charts, the Query page, metrics, and Run in the chart editor always ask the database.
- [x] With query recording on, a kept answer has an entry that says so.
- [x] Kept results stay within the memory limit, and never reach Glint's database or logs.
- [x] The existing end-to-end tests pass unchanged.
- [x] Its main journey has an end-to-end test: a chart of the time it ran stays the same after a reload, changes with Refresh, and changes with every reload once the dashboard doesn't keep results.

## Build Order

One step, on the branch `dashboard-caching`. "Every time" in [Dashboards](006-dashboards.md), the comments in `proto/`, and the rule in `CLAUDE.md` change with it.

## Decisions

1. **15 minutes by default, and on after upgrading.** That covers people opening a dashboard around the same time, and is short enough that few would notice an old number.
2. **A result lasts as long as the time chosen, up to 24 hours,** and midnight doesn't end it.
3. **In memory, not in Glint's database.**
4. **The rule about customers' data is narrowed, not removed,** with the wording above.
5. **Anyone who can open a dashboard can refresh it,** Viewers included, as before.
6. **Any Editor can turn keeping off for a dashboard.** They know what it reports on, and Queries at once still protects a Postgres database. An admin's default isn't a limit.
7. **A dialog for a dashboard's settings,** rather than a page.
