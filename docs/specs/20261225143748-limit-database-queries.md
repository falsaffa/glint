# Limit Queries on a Database

Status: Built

## Goal

However many people have dashboards open, Glint runs only so many queries at once on a customer's database. The others wait their turn, and an admin can change how many.

## Today

- A dashboard asks for 4 charts at a time in each browser tab. That is the only limit, and it's in the browser.
- The server has none. Each query opens its own connection to the database and closes it afterwards, so queries running and connections open are the same number.
- So it grows with people: 3 dashboards open at once are 12 connections, and 25 are 100, which is all that Postgres allows by default. AI apps, the Query page, and lists of filter values add to it.

## How the limit is chosen

**Postgres can't tell Glint a good number.** What a read-only user can ask, on Postgres 10 and 18:

| Postgres says | Useful for |
|---|---|
| How many connections it allows, in all, for this user, and for this database | A ceiling that Glint must stay under |
| How many are open now | Only that moment. Other apps come and go |
| How many CPU cores it has | It doesn't say. This is what the right number depends on most |

100 allowed connections says nothing about whether the server has 2 cores or 64. So Glint starts from a default that is safe for a small server, an admin can change it, and what Postgres says is used to warn when the number is too high.

## Requirements

### The limit

- Each Postgres connection in Glint has **Queries at once**, from 1 to 100. It's **8** at first, for existing connections too.
- It counts everything that opens a connection to read data: charts, dashboards, the Query page, metrics, segment counts, lists of filter values, AI apps, and schema syncs. **Test connection** doesn't count, so an admin can still test a busy database.
- The server enforces it, so it holds however many people, tabs, and apps there are.
- The limit is each connection's own, since each can be to a server of a different size.

### BigQuery

Glint doesn't limit how many queries run at once on BigQuery. Google runs them on its own machines, lines them up itself when there are many, and charges by the data read, which already has a limit. So its form has no number to set, and says so where the number would be:

> **Queries at once**
> Not limited for BigQuery, which can't be slowed down in the same way. Google runs its queries on its own machines, and lines them up itself when there are many. To keep costs down, limit the data a query can read.

### Waiting

- With every place taken, a query waits. The next place goes to **whoever has the fewest queries running**, and among equals to whoever's last turn was longest ago. So someone who opens one chart isn't stuck behind another person's 20.
- An AI app counts as the person who connected it.
- Leaving the page, or cancelling, gives up the place in line.
- Waiting doesn't count towards a query's 30 seconds, or the time shown for it, in the audit log too.
- After 30 seconds in line, it gives up: "This database is busy with other queries. Try again in a moment." The wait and the query then stay within the 60 seconds after which many proxies give up.

### When the database itself says no

- If Postgres refuses because it has too many connections, from other apps for example, Glint tries again until the 30 seconds are over, instead of failing at once. If it's still full then: "This database has too many connections open. Try again in a moment."
- **Test connection** warns if Postgres allows fewer connections than the setting: "This database lets glint_reader open 5 connections, and Glint may run 8 queries at once. Lower it to 5 or less."

### Settings

In the connection's form, for admins:

> **Queries at once** `8`
> Others wait their turn. Lower it if Glint slows the database down. About twice its number of CPU cores is a good start.

## What it means for speed

Three people open a dashboard of 20 charts at the same moment, and each query takes half a second:

| | Connections | The last chart is there after |
|---|---|---|
| Today | 12 | 2.5 seconds |
| With the limit | 8 | 4 seconds |

That assumes the database is as fast with 12 queries as with 8. On a small server it isn't: they share its cores, and each takes longer.

One person alone sees no difference, since a dashboard asks for only 4 at a time. That stays, because a browser has few requests to a site at once, and charts waiting in line would hold up everything else on the page.

## Design

- One queue for each connection, in memory, in `backend/internal/connections/turns.go`. Every place that runs a query goes through it, and a test fails if one doesn't.
- Each customer runs one Glint server, so memory is enough. With several, each would have its own limit.
- A new column on `connections`, and a field in the API. AI apps can set it when they add a connection, and can't change it, as with the other fields.
- A changed limit counts from the next query. Queries that are running finish.
- Logs say when queries give up waiting, with the connection's ID, and never the SQL.

### With caching

The queue is below the cache to come. An answer from the cache takes no place in line, so the more is cached, the less the limit is felt. Running the same query only once when several people ask for it together belongs to the cache.

## Acceptance Criteria

- [x] 60 queries at once, from 3 people, never run more than 8 at a time, counted in Postgres.
- [x] With one person's 20 queries waiting, another person's first query is the next to start.
- [x] A query that's cancelled while waiting never reaches the database, and frees its place in line.
- [x] Places are freed when a query fails, times out, or can't connect.
- [x] A query that waits 30 seconds gives up with the message above, and one that waits less has its full time to run.
- [x] When Postgres is out of connections for a moment, a query waits and then runs.
- [x] Changing the setting counts from the next query. Only admins can.
- [x] Test connection warns when Postgres allows fewer.
- [x] BigQuery's form says that there's no limit, and why.
- [x] Its main journey has an end-to-end test.

## Not in this

- **Keeping connections open to use again.** It would save connecting for each query, and hold connections while nobody uses them. One query's settings could then reach the next, which Glint avoids on purpose.
- **One limit for several connections to the same server.** Each has its own, so an admin divides the number between them.
- **Saying in a chart that it's waiting.** It shows as loading, as today.

## Build Order

One step: the queue, the setting, and the warning in Test connection.

## Decisions

1. **8 at once** as the default, about right for a server with 4 cores.
2. **The limit is each connection's own,** and BigQuery's form says why it has none.
3. **People take turns by who has the fewest running,** rather than first come, first served.
