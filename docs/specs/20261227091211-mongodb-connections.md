# MongoDB connections

Status: Building

## Goal

An admin can connect Glint to a MongoDB database. After that, what people do every day on a Postgres or BigQuery connection works on this one too: browsing what's in it, writing a query, making a chart, saving it, putting it on a dashboard or in a document, Analyze, chart and dashboard filters, time grain, context, access, and AI apps.

A MongoDB query is a pipeline of steps, so the chart view also shows those steps above the query. There, people can add, remove, and reorder them. Common ones, such as grouping and summing, can be built from a short form, and aggregates can be stacked, such as a sum for each customer and then the average of those sums for each month. Someone who doesn't write MongoDB queries can still build and change a chart.

MongoDB differs from the databases Glint has in three ways, and they shape this spec:

1. **It has no SQL.** Glint reads SQL to find filters, time grains, the tables a query reads, and segments' conditions, and it writes SQL for filter value lists and for checking segments. Each of those needs a MongoDB equivalent. Spec [005](005-chart-filters.md) chose to read the query people write rather than ask for placeholders. That still holds, so Glint has to read MongoDB queries as well as it reads SQL, and say nothing when it isn't sure.
2. **It has no schema.** A collection's documents can each have different fields, and the same field can hold a date in one document and a string in the next. Glint has to work out the shape from the documents themselves. It must keep only names and types, and treat odd types without dropping data or guessing.
3. **It has no read-only mode.** There's no read-only transaction and no read-only token. Protection comes from what Glint lets a query do, from the database user, and from tests against a real server.

## Requirements

### What a query is

A MongoDB query in Glint is one aggregation pipeline on one collection, written as JSON:

```json
{
  "collection": "orders",
  "pipeline": [
    { "$match": { "created_at": { "$gte": { "$date": "2026-01-01T00:00:00Z" } }, "status": "paid" } },
    { "$group": { "_id": { "$dateTrunc": { "date": "$created_at", "unit": "month" } }, "total": { "$sum": "$total" } } },
    { "$sort": { "_id": 1 } }
  ]
}
```

- **The JSON is MongoDB's Extended JSON** (v2, relaxed or canonical), so dates, ObjectIds, 64-bit integers, and decimals can be written exactly: `{"$date": …}`, `{"$oid": …}`, `{"$numberLong": …}`, `{"$numberDecimal": …}`. It's the format MongoDB's tools and drivers use, and AI apps write it well.
- **Only `aggregate`.** A pipeline covers everything a `find` can do, so there's one kind of query to read, check, and filter.
- **Not the shell's syntax.** `db.orders.aggregate([…])` with `ISODate(…)` and unquoted keys is JavaScript, which Glint would have to parse by hand. Spec 005 already ruled that out for SQL. A query that looks like the shell's gets an error that shows the same query as JSON.
- **The word follows the connection.** Wherever the website says "SQL" about a connection's queries, a MongoDB connection's say "query": the editor, the Filters tab, "Not found in the query", context entries, and the audit log.
- **The API calls it `query`, for every kind.** Each `sql` field gets a `query` beside it. The server prefers `query`, and reads `sql` only when `query` is empty. Answers fill in both, so a client built against the old fields keeps working. AI apps see only `query`. See "API".

### Adding a connection

- **Add connection** offers Postgres, BigQuery, ClickHouse, and MongoDB. The kind can't change later, as now.
- A MongoDB connection has these fields:

| Field | Notes |
|---|---|
| Name | As for the others |
| Connection string | Optional. Pasting one, such as Atlas's `mongodb+srv://glint_reader:<password>@cluster0.abcd.mongodb.net/?retryWrites=true`, fills in the fields below in the browser. The password goes to its own field, and the string isn't kept |
| Address | `mongodb+srv://cluster0.abcd.mongodb.net`, or one or more `host:port` |
| Username, Password | As for Postgres |
| Database | The one database the connection reads. Required |
| Sign-in database | Where the user is defined (`authSource`). Starts as `admin`, as on Atlas |
| TLS | **Verify**, for new connections and the only choice for `mongodb+srv://`, **Require**, or **Off** |
| Read from | **A secondary when there is one**, to start with, or **The primary** |
| Time zone | As for the others |
| Most queries at once | As for Postgres. See [Limit Queries on a Database](20261225143748-limit-database-queries.md) |

- **Options in a pasted string** are read only from a short list: `replicaSet`, `authSource`, `tls`/`ssl`, and `readPreference`. Glint ignores the options that don't apply to a reader, such as `retryWrites`, `w`, and `appName`. It refuses any other option and names it, along with why. In particular:
  - **Options that name a file,** such as `tlsCAFile` and `tlsCertificateKeyFile`. They'd make Glint read files on its own machine.
  - **Sign-in other than a password** (`MONGODB-AWS`, `MONGODB-OIDC`, `MONGODB-X509`, `GSSAPI`, `PLAIN`). AWS and OIDC take credentials from the machine Glint runs on, not from the admin. Only SCRAM is accepted.
  - **Options that skip checking the server,** such as `tlsInsecure`. They're the **Require** choice, which is made in the form.
- **The password** follows [001](001-postgres-connection.md): it's encrypted, never returned or logged, and kept when it's left blank on edit. Changing the address or TLS needs the password again, so nobody can point a stored password at their own server. SCRAM never sends the password itself, so it's allowed with every TLS choice, as for Postgres.
- **The form explains** how to make a user that can only read: the built-in `read` role on the one database, with the command for the shell and the steps for Atlas. On Atlas, it also mentions that the cluster only accepts addresses on its IP access list.
- **Test connection** and **Save** tell these apart:
  - the address can't be found or reached, with a hint about Atlas's IP access list when it's Atlas
  - the username or password is wrong
  - TLS failed
  - the server is older than 5.0
  - the server isn't MongoDB itself, such as Amazon DocumentDB or Azure Cosmos DB, which accept the same drivers but lack what Glint needs
- **Warnings** are given rather than errors when the user can change data, and when the database has no collection the user can read. MongoDB doesn't say whether a database exists, so a misspelled name looks empty, and the warning says to check it.

### Schema

- **Collections appear as tables,** with views and time-series collections marked as such. The database is the schema, as there's only one.
- **Fields come from sampling documents.** Each sync reads up to 1,000 documents from each collection, picked at random by MongoDB (`$sample`). From them it keeps each field's name, its types, and how many of the documents have it. It keeps no values, and no document leaves memory. This is the one place Glint reads documents to describe a database, so the spec says so: it reads rows for a purpose, the shape, and keeps none of them.
- **A collection with a `$jsonSchema` validator** is described from the validator, and its documents aren't read.
- **Nested fields** are listed by their full path, such as `address.city`, as BigQuery's records are. Fields of documents inside an array are listed as `items.price`, and marked as being inside an array, since `$match` on them matches any element.
- **Field names that are data,** such as an object keyed by customer ID, aren't kept. When an object has more than 50 different keys across the sample, Glint lists it as one field of type `object`, and keeps none of its keys.
- **A field's type** is its BSON type, by MongoDB's own names: `string`, `int`, `long`, `double`, `decimal`, `date`, `bool`, `objectId`, `object`, `array`, `binData`, and so on. A field seen with more than one type lists each, with how often it was seen. For example, `total: int 97%, string 3%`.
- **`_id` is the primary key.** There are no foreign keys.
- **The cost is bounded.** Sampling reads from where **Read from** says, takes its turn like any query, and stops each collection after 10 seconds, so a sync can't slow a production database for long.

### Running queries

- Glint reads the query first and refuses what isn't one pipeline on one collection. A refusal points at the stage it's about.
- **Stages are allowed by name,** not refused by name, so a stage MongoDB adds later stays refused until Glint has looked at it. Allowed: `$match`, `$project`, `$addFields`, `$set`, `$unset`, `$group`, `$sort`, `$limit`, `$skip`, `$count`, `$unwind`, `$lookup`, `$graphLookup`, `$unionWith`, `$facet`, `$bucket`, `$bucketAuto`, `$sortByCount`, `$replaceRoot`, `$replaceWith`, `$sample`, `$setWindowFields`, `$densify`, `$fill`, `$redact`, `$geoNear`, `$documents`, `$search`, `$searchMeta`, and `$vectorSearch`. Sub-pipelines, in `$lookup`, `$unionWith`, and `$facet`, are checked the same way.
- **Refused, with why:**
  - `$out` and `$merge`, which write
  - `$where`, `$function`, and `$accumulator`, which run JavaScript on the server
  - stages that read about the server rather than the data, such as `$currentOp`, which shows other people's queries, `$listSessions`, `$collStats`, `$indexStats`, and `$planCacheStats`
  - `$changeStream`, which never ends
  - `$lookup` or `$unionWith` from another database, which the connection's access and schema don't cover
- **Limits** are Glint's usual ones: time, rows, and size. The time limit is also given to MongoDB (`maxTimeMS`), in case Glint stops. Cancelling also stops the query in MongoDB.
- **Errors** show MongoDB's message and its code name. Glint's own errors, such as invalid JSON, a refused stage, or a missing `collection`, mark their place in the query.
- **Every query is marked** with the app name `glint` and the comment `glint`, so a database admin can find Glint's queries in MongoDB's logs and profiler.

### Results

A pipeline returns documents, and a chart needs rows and columns.

- **Columns** are the documents' fields in the order they first appear. `_id` comes first, as MongoDB returns it.
- **An object becomes columns by its path.** `{"_id": {"month": …, "region": …}, "total": …}`, which `$group` often returns, is the three columns `_id.month`, `_id.region`, and `total`. A field that's an object in some documents and not in others is shown as JSON instead.
- **A missing field is null.** The results table shows it as it shows null. Glint doesn't fill in or drop the document.
- **A column's type** is the BSON type its values share. Numbers of different BSON types share one column type: `decimal` if any value is one, otherwise `double` if any is one, otherwise `long`. Values of different kinds of type, such as numbers and strings, make the column `mixed`. Charts treat a `mixed` column as text, so a chart that needs numbers says so rather than leaving the odd values out.
- **Values keep every digit,** as now. `long` and `decimal` values are text. A date is shown in UTC, in ISO 8601, as BigQuery's timestamps are. An ObjectId is shown as its hex, arrays as JSON, and binary as Base64.
- **BSON's own `Timestamp` type**, which MongoDB uses internally and rarely holds users' data, is given the type `bson-timestamp`. In Postgres, `timestamp` means a date and time, and charts would treat it as one.
- **At most 500 columns.** A pipeline without `$project` on documents with many fields could make thousands. More than 500 columns are cut off and marked as cut off, as rows are.

### Charts and Analyze

- Every chart type works, and Glint knows that `date` is a time and that `int`, `long`, `double`, and `decimal` are numbers.
- Analyze works on results, not queries, so it needs no change.
- The distribution chart's **Count in the SQL** button is **Count in the query** for MongoDB. It adds a `$group` and a `$sort` stage to the end of the pipeline in the editor.

### The editor

- It highlights and checks JSON, and it suggests collection names after `"collection"` and `"from"`, field paths such as `"$created_at"` from the synced schema, stage names, and operators.
- **Formatting** re-lays the text without reading its values. It never changes a number or a key's place.
- The schema browser lists collections, nested fields, and their types.

### Steps

Each stage of the pipeline is a **step**. The steps are shown in the strip above the query, between the button that hides the query and **Run**. That strip stays when the query is hidden, so steps can be changed without opening the JSON.

**Steps are switched on in the Connection tab.** Beside the database, a MongoDB connection has the switch **Multi-step aggregates**. It starts off, and then the query is one step, with no strip, as for SQL. Switched on, the strip shows every stage, and the query can be built and moved through step by step. The switch is each person's own choice, kept in their browser, and holds for every MongoDB chart they open. It changes how the query is shown and nothing about the chart, so it doesn't enable Save.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ [⌃]  ① Match ▸ ② Group by month: sum of total ▸ ③ Group by month: ⋯  [+ Step]  [Run] │
├─────────────────────────────────────────────────────────────────────────────┤
│ { "collection": "orders", "pipeline": [ …                                   │
```

**The query is the only truth.** The steps are a view of the pipeline, read from it each time it changes, and nothing about them is stored apart from it. A step made with a form is an ordinary stage in the JSON. A stage written by hand is a step like any other. What runs is always what the query says.

**Each step shows** its number, its kind in plain words, and a short summary:

| Stage | Shown as |
|---|---|
| `$match` | Match: `status`, `created_at` |
| `$group` | Group by month of `created_at`: sum of `total` |
| `$sort` | Sort by `_id.month` |
| `$limit` | Limit to 10 |
| `$project`, `$addFields`, `$set`, `$unset` | Choose fields, Add fields, Remove fields |
| `$unwind`, `$lookup`, `$unionWith`, `$count` | Unwind `items`, Look up `customers`, Add rows from `refunds`, Count |
| Any other | Its stage name |

A long pipeline scrolls sideways in the strip, and the step being edited stays in view.

**What people can do with a step:**

- **Click it** to select it in the query, opening the query if it's hidden. A step that has a form opens its form as well.
- **Add a step** with **+ Step**, at the end, or after a step from that step's ⋯ menu. The menu lists the steps that have forms first, then the others.
- **Remove a step,** or **move it earlier or later,** from its ⋯ menu.
- **See the results after a step,** from its ⋯ menu. Run then stops after that step. The toolbar says **After step 2 of 4**, the later steps are dimmed in the query, and **Show all steps** returns to the whole pipeline. This is for checking a step while building, and lasts only for the current viewing. A saved chart, a dashboard, a document, and an AI app always run every step.

Every change through the steps is a change to the query's text. It's one undo in the editor, it enables Save, and nothing runs until **Run**, except that **See the results after a step** runs at once. Only people who can change the query get these controls. Others see the steps as words, without the ⋯ menus, and the read-only chart page shows the query as it's written, as it does for SQL.

**Steps with forms** are the common ones in a chart:

| Step | The form asks for | It writes |
|---|---|---|
| **Group** | What to group by: fields, and a unit for a date, such as by month. What to work out: Count, Sum, Average, Smallest, or Largest of a field, each with a name | `{"$group": {"_id": {"month": {"$dateTrunc": {"date": "$created_at", "unit": "month", "timezone": "Europe/Paris"}}}, "total": {"$sum": "$total"}}}` |
| **Match** | Conditions: a field, how to compare it (is, is not, is one of, more than, less than, between, since, before), and values | `{"$match": {"status": "paid", "created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}}}}` |
| **Sort** | Fields, each ascending or descending | `{"$sort": {"_id.month": 1}}` |
| **Limit** | A number | `{"$limit": 10}` |

The other steps, such as Unwind and Look up, add the stage's shape to the query and select where to type.

- **Several aggregates in a row.** Each step's form offers the fields that come out of the step before it. After a Group, those are its group-by fields and what it works out, such as `_id.customer`, `_id.month`, and `total`. So "the average order total per customer, by month" is two Group steps: first by customer and month with the sum of `total`, then by `_id.month` with the average of `total`. When Glint can't tell what comes out of the step before, such as after an `$addFields` with an expression, the form takes a field's name typed in.
- **Dates are grouped in the connection's time zone,** and the form writes it into the stage as `timezone`, so it shows in the query. Weeks start on Monday, written as `"startOfWeek": "monday"`.
- **No group-by fields** means one row for everything, written as `"_id": null`.
- **A form reopens** for a stage Glint can read back into it whole, whether the form wrote it or a person did. A stage with anything the form doesn't have, such as an expression in a Group, is edited in the query, and its ⋯ menu says so.
- **Values a person types into a form** become part of their own query, as if they had typed them in the JSON. The form builds the stage as an object and writes it out as JSON, never by joining text, so a value with quotes or a `$` in it stays a value. In a Match, a value starting with `$` is a value, as `$match` reads it.
- **Steps work with the rest of Glint.** A Match step's conditions are found as filters, and a Group step by month is found as a time grain, so a chart built only with forms can still be filtered and regrouped on a dashboard.
- **When the query can't be read,** the strip says so and shows no steps. **Run** still runs it, and shows the error.
- **Stages inside a stage,** such as a `$lookup`'s pipeline or a `$facet`'s branches, are part of their step and aren't steps themselves in this pass.

### Filters

Glint finds the same kinds of filters as on SQL, in the same places, and they work on charts, dashboards, documents, and metrics. As in SQL, a condition is offered only where Glint is sure what changing it does.

**Where conditions are:** in `$match` stages, wherever they are in the pipeline, and in the pipelines of `$lookup`, `$unionWith`, and each `$facet` branch. They take the place of SQL's CTEs and subqueries. Each target says where it is, after "in the", as SQL's do: "`$match` of stage 1", "`$lookup` from `refunds` › `$match` of stage 2", or "`$facet` branch `byRegion` › `$match` of stage 1". Its key counts `$match` stages rather than all stages, so a filter stays on its conditions when a `$sort` is added before them. A `$match` after a `$group` works as SQL's `HAVING` does.

**What counts:** a field compared with a value, joined with the other conditions by being in the same `$match`, or inside a top-level `$and`. Conditions inside `$or`, `$nor`, or `$not` aren't offered, as in SQL.

| Kind | Written as |
|---|---|
| Date | `{"created_at": {"$gte": {"$date": "2026-01-01T00:00:00Z"}, "$lt": …}}`, and inside `$expr`: `{"$gte": ["$created_at", {"$dateSubtract": {"startDate": "$$NOW", "unit": "day", "amount": 30}}]}` |
| Text | `{"status": "paid"}`, `{"status": {"$eq": "paid"}}`, `$in`, `$ne`, and `$nin` with strings |
| Number | `{"total": {"$gt": 100}}`, with any of `$eq`, `$gt`, `$gte`, `$lt`, `$lte`, and a number or `{"$numberDecimal": …}` |
| True or false | `{"is_test": false}` and `{"is_test": {"$eq": false}}` |

**Reading the written value:**

| Query | Shown as |
|---|---|
| `{"$gte": {"$date": "2026-01-01T00:00:00Z"}}` | Since Jan 1, 2026, when the connection's time zone is UTC |
| `{"$gte": …, "$lt": …}` | Between |
| `{"$dateSubtract": {"startDate": "$$NOW", "unit": "day", "amount": 30}}` | Last 30 days |
| `{"$dateTrunc": {"date": "$$NOW", "unit": "month"}}` | This month. Only when its `timezone` is the connection's, or it has none and the connection's is UTC. Otherwise it's shown as written |
| `"$$NOW"` | Now |

In MongoDB, "now" can only be written inside `$expr`, so relative periods are found only there.

**The field's type** comes from what Glint knows of the field as it is at that stage:

- While every earlier stage leaves the field as it is, such as `$match`, `$sort`, `$limit`, `$lookup` into another field, or a `$project` that keeps it, the field is the collection's. Its type comes from the synced schema, and text pickers list its values.
- After a stage that makes or changes it, such as `$group`, `$addFields`, `$unwind`, or `$replaceRoot`, its type comes from the written value alone, and text pickers offer the written values, as for SQL's `lower(o.status)` in [008](008-dashboard-filters.md).

**Glint stays silent:**

- On a field that holds more than one kind of type in the sample, such as dates in most documents and strings in some.
- On dates stored as strings or as numbers. They're common in MongoDB, but comparing strings is only right when every value has the same format, which Glint can't be sure of. The Filters tab says why the condition isn't offered.
- On arrays. `{"tags": "vip"}` means "has `vip` among its tags", which no filter kind says yet.
- On conditions on `_id` and other ObjectIds.
- On queries that already contain a placeholder of Glint's (see "Values as parameters").

**Changing a value** works as in 005. The target's first condition takes the new value, its others are removed, and "All time" or "Any" removes them all. The rest of the pipeline is unchanged, value for value, with its keys in the same order.

**Where MongoDB's meaning differs from SQL's,** Glint writes conditions that mean what the same filter means on SQL:

- **Missing fields and other types.** `$match` compares a value only with values of its own kind, and leaves out documents without the field, as SQL's comparisons leave out nulls. `$expr` compares across kinds, so `{"$lt": ["$created_at", …]}` matches every document without a `created_at`, and `{"$gt": ["$total", 10]}` matches every `total` that's a string. A condition Glint writes in `$expr` also checks its value's type, so a filter means the same in both.
- **"None of"** is written as `$nin` with `null` added, so documents without the field are left out, as SQL's `NOT IN` leaves out nulls. A written `$nin` or `$ne` is read as "None of".
- **Strings in expressions.** In `$expr`, a string that starts with `$` is a field path, so a value is always wrapped in `$literal` there.
- **Weeks.** `$dateTrunc` starts weeks on Sunday unless it says `"startOfWeek": "monday"`, so only that is read as "This week", as with BigQuery's `WEEK`.

**Text value lists** come from the collection, through a pipeline Glint builds from the synced schema, never from what a person typed. It's a `$group` on the field, sorted, and limited to 500, with the usual short time limit. A field name Glint can't write safely as a path, such as one with a `$` or a `.` in it, gets the written values instead.

### Time grain

- **What counts:** `{"$dateTrunc": {"date": "$created_at", "unit": "month"}}`, also with `timezone`, in `$group`'s `_id`, `$project`, `$addFields`, `$set`, and `$setWindowFields`, at any level. All of a field's in one stage are one time grain, as all of a column's in one `SELECT` are.
- **Units** are the same eight, from second to year. Glint writes weeks as `"unit": "week", "startOfWeek": "monday"`, and writes the unit as one of its own fixed words, as for SQL.
- **The time zone stays as written.** Without `timezone`, MongoDB truncates in UTC. Glint doesn't add one, since that would change what each period holds.
- **Glint stays silent** where the SQL rules say so, and also when `binSize` isn't 1, or when the unit or the time zone isn't a constant.
- **Not offered in this pass:** `$dateToString` with a format such as `%Y-%m`, and grouping by `{"$year": …}` and `{"$month": …}`, which many MongoDB queries use, are like SQL's `to_char` and `extract`.

### Context

- **A segment** is a `$match` condition on one collection, such as `{"status": "active", "$expr": {"$lt": ["$trial_ends_at", "$$NOW"]}}`. A segment that needs another collection, which SQL writes with `EXISTS`, can't be one in this pass. It's written as a note, or as a metric.
- **Checking a segment** runs `[{"$match": …}, {"$limit": 1}]`, and counting it runs two `$count`s, each in its turn.
- **A condition is found in a query** when a `$match` on the same collection has the same conditions, compared as parsed, so spacing and key order don't matter.
- **The collections a query reads** are its `collection`, and the `from` and `coll` of its `$lookup`, `$graphLookup`, and `$unionWith` stages. Context about them is shown after a query, as for tables.
- **Metrics** are a pipeline, a chart config, and filters, and work once filters do.

### AI apps

- `list_connections` says each connection's kind. For a MongoDB connection, it also gives the query's format and one example, in `query_format`, so only apps with a MongoDB connection read about it. It tells them to write such a query wherever the instructions say SQL.
- `run_query`, `show_new_chart`, and the tools that save charts take the query in `query`, for every kind. `show_new_chart`'s says it's a statement or a MongoDB pipeline. The others say nothing more, since the tools had only bytes to spare under their limit, and `query_format` says it.
- The instructions say Glint runs "read-only queries on the organization's databases", which also holds for ClickHouse, and is what fits. They stay under their 4 KB limit, and the tools under theirs, of 88 KB, or 92 KB with those for reviewing context. Only a few bytes of those 92 are left.
- AI apps can add a MongoDB connection but not change or delete one, as now. The password would become part of the conversation, so the tool tells the app to first offer adding it on the website, as for BigQuery.
- Charts in AI apps need no change, since their page draws results.

### Everything else

- Who can query, grants, dashboards, documents, bookmarks, search, notifications, the dashboard cache, and the audit log work without changes. The audit log names a MongoDB connection's settings: address, username, database, sign-in database, TLS, and Read from, and "Password: New" when it changes.
- With **Record every query** on, the audit log keeps the pipeline, as it keeps SQL. Pipelines, filter values, and results are never logged. That includes the MongoDB driver's own command logging, which Glint keeps off, because commands carry pipelines and values.

### Not in this pass

- The shell's syntax, comments in queries, and `find` queries
- MongoDB's SQL interface, which is only on Atlas, and only through JDBC and ODBC
- Signing in other than with a password: X.509, AWS, OIDC, LDAP, and Kerberos
- SSH tunnels, and a certificate authority of the organization's own, as for Postgres
- More than one database on a connection, and `$lookup` across databases
- Filters on dates stored as strings or numbers, on arrays, and on ObjectIds
- Time grains from `$dateToString`, `$year`, and `$month`
- Amazon DocumentDB, Azure Cosmos DB, and FerretDB
- Live results from change streams
- Filters inside `$search` and `$vectorSearch`
- Steps for SQL. A SQL query could show its CTEs as steps, but SQL's steps aren't as easy to split and join again as a pipeline's
- Steps inside a stage, such as a `$lookup`'s pipeline, and forms for the steps other than Group, Match, Sort, and Limit
- Switching a step off while keeping it in the query. See "Decisions"

## Design

### Read-only, in layers

MongoDB has no read-only transaction, so protection comes from:

1. **What Glint runs.** Only the `aggregate` command, through one function in `source/mongodb`, and only after the stages are checked against the list above. `$out` and `$merge` are the only stages that write. The list also keeps out server-side JavaScript, and stages that show other people's queries or sessions.
2. **The user.** The form asks for one with the `read` role, and **Test connection** warns when it can do more. It asks MongoDB with `connectionStatus` and `showPrivileges`, which lists what the user may do.
3. **Where it reads from.** Reading from a secondary keeps Glint's queries off the server that takes the application's writes.

A query that's cancelled has to stop in MongoDB, not only in Glint. When a context is cancelled or its deadline passes, the Go driver closes the query's connection, and MongoDB stops an aggregate whose client has gone. Step 1 found that this stopped the query within 1.5 seconds on 5.0 and 9.0, so Glint needs nothing more, such as `killSessions`. `maxTimeMS` is sent as well, in case Glint itself stops. The driver's timeout error names the server's address and port, so Glint writes its own message for the time limit.

### What the tests found

Run on December 27, 2026, on MongoDB 5.0.33 and 9.0.9, each a one-member replica set with sign-in required, with the Go driver v2.11.0. The collection had 200,000 orders. One in ten had no `created_at`, and one in seven had its `total` as a string. Both versions gave the same results.

| Tried | Result |
|---|---|
| `$out` and `$merge` as a `read` user | Refused |
| `$out` and `$merge` as a `readWrite` user | Allowed, so Glint has to refuse them itself |
| `$function` and `$accumulator` as a `read` user | Allowed: JavaScript runs on the server for anyone who can read |
| `$where` inside a pipeline's `$match` | Refused by MongoDB in any case |
| `$currentOp` and `$listSessions` of all users, as a `read` user | Refused. Of the user's own: allowed |
| `$collStats` and `$planCacheStats` as a `read` user | Allowed. The plan cache shows the shapes of other people's queries on the collection, including the application's |
| `$indexStats` as a `read` user | Refused |
| `connectionStatus` with `showPrivileges` | No write actions for `read`. `insert`, `update`, `remove`, `createCollection`, `dropCollection`, and `createIndex` for `readWrite` |
| Cancelling the context, with nothing else | The query stopped in the server within 1.5 seconds |
| A context deadline | The same, with or without the driver's own timeout set |
| `killSessions` on the user's own session | Allowed, but not needed |
| `maxTimeMS: 2000` | `MaxTimeMSExpired` after 2.0 seconds |
| `$sample` of 1,000 from 200,000 | A random cursor (`MULTI_ITERATOR`) that examined no documents through a scan |
| `created_at < Feb 1` in `$match` | 40,176 |
| The same in `$expr` | 60,176: also the 20,000 without `created_at` |
| The same in `$expr`, checking that the value's `$type` is `date` | 40,176 |
| `created_at >= "2026-01-01"`, a string, in `$match` | 0: a string never matches a date |
| `total > 10` in `$match`, as a number or as `NumberDecimal("10")` | 153,755 both ways: numbers of every type compare by value |
| `total > 10` in `$expr` | 182,327: also the 28,572 strings, which sort above numbers |
| `$nin: [Feb 1]` on `created_at` | 200,000, including those without it |
| `$nin: [Feb 1, null]` | 180,000 |
| `{"status": "$status"}` in `$match` | 1: the document whose status is the text `$status` |
| `{"$eq": ["$status", "$status"]}` in `$expr` | 200,000: the second is read as the field |
| `{"$eq": ["$status", {"$literal": "$status"}]}` in `$expr` | 1 |
| `$dateTrunc` of Thursday, Jan 1, 2026, by week | Sunday, Dec 28. With `startOfWeek: "monday"`: Monday, Dec 29 |
| `$dateTrunc` by day, with `timezone: "Europe/Paris"`, of 23:30 UTC on Jan 1 | 23:00 UTC on Jan 1, which is midnight on Jan 2 in Paris |
| An aggregate with `comment` and the client's `appName` | Both in the profiler's entry |
| A `read` user on a database that doesn't exist | Empty lists and empty results, with no error |
| `secondaryPreferred` with no secondary | Reads from the primary, with no error |
| The driver's `UnmarshalExtJSON` | Refuses a `$date` without a time, such as `"2026-01-01"`, and comments. Keeps both of two duplicate keys. Ignores whatever follows the first document |

What follows from it:

- **Glint refuses `$out`, `$merge`, `$function`, `$accumulator`, `$collStats`, and `$planCacheStats` itself,** since MongoDB lets some of them through for a `read` user, and all of them for a user that can write.
- **Every condition Glint writes in `$expr` checks its value's type,** for numbers and text as well as dates. Otherwise a number filter also matches strings, and "Before" also matches documents without the field.
- **Glint reads the JSON itself first,** and refuses duplicate keys and anything after the query, before handing it to the driver.
- **A date Glint writes always has a time,** such as `{"$date": "2026-01-01T00:00:00Z"}`. A form or a person writing `"2026-01-01"` gets an error that shows the full form.

Still to check by hand, on a free Atlas cluster: `mongodb+srv://`, TLS, and how a refusal by the IP access list looks, for their messages.

### One interface, three databases

`source.Database` stays as it is: `Test`, `ReadSchema`, and `Query(ctx, query, params, limits)`. For MongoDB, `query` is the JSON text, and `source/mongodb` is the only code that connects to MongoDB, with the official Go driver (`go.mongodb.org/mongo-driver/v2`).

What's spread around today has to come together first. `connections` builds SQL in three places: values for text pickers, and checking and counting segments. It also asks whether a connection is BigQuery in several more. Those become one **language** for each kind, behind an interface: find and apply filters, read the tables and conditions in a query, build a value-list query, build a segment's check and count, and quote a name. Postgres and GoogleSQL are two languages over SQL, and MongoDB is a third. `connections` asks the language and never the kind. The same happens on the website, where `dialects.ts` becomes a language for each kind: the editor, formatting, Count in the query, and the word "SQL" or "query".

**A client is kept for each connection,** unlike Postgres, where every query has its own connection. A MongoDB client finds the servers, keeps a pool, and signs in for each connection it opens. On Atlas, that's a DNS lookup and TLS before every query. Nothing set by one query reaches the next, so the reason for a fresh connection with Postgres doesn't apply. The pool holds no more than the connection's **Most queries at once**. The client is closed after 10 minutes unused, and at once when the connection changes or is deleted.

### Reading pipelines

`backend/internal/filters` gets a reader for pipelines next to the two for SQL. It shares the kinds, periods, values, targets, and rewriting with them.

- **Positions.** The website highlights conditions, and the API gives positions in characters. Go's `encoding/json` decoder reports where each token is. Glint builds a tree of the query from its tokens, with each value's start and end, and reads Extended JSON's typed values with the driver's own `bson.UnmarshalExtJSON`. Both are standard, and neither is a hand-written parser of a language.
- **Duplicate keys** are refused. JSON allows them, but which one MongoDB would use isn't something Glint should guess.
- **Targets' keys** follow the SQL ones: `main/1/match/created_at`, `lookup:refunds/2/match/created_at`, and `facet:byRegion/1/match/region`.

### Reading steps

The server reads the steps, with the same reader as filters, and the website asks it, as it does for filters. So the steps, the filters, and what runs all come from one reading of the query.

- **`QueryService.ReadSteps(connection_id, query)`** returns each step: its stage, where it is in the text, its summary's parts, and, for a stage its form can take whole, the form's fields. It also returns the fields that come out of each step, where Glint can tell, from the synced schema at the start and from each step after that. The page calls it with `FindFilters`, after the same pause in typing.
- **Writing a step happens in the browser.** A form's fields become an object, then JSON, which replaces the step's text at its place, or goes between two steps. Removing and moving steps work on the same places. Each is one change in the editor, so one undo brings it back.
- **The results after a step** are run by `RunQuery` with `stop_after_step`. The server cuts the pipeline there, after reading it, and applies the filters to the steps that are left. It's refused for a saved chart's run, a dashboard's, and a document's, which always run every step.
- **`ReadSteps` is hidden from AI apps,** whose `mcp` option says that they read and write the pipeline itself. It reads no data, so it's in `auditlog/methods.go` as recording nothing.

### Values as parameters

A pipeline has no placeholders like `$1`, so Glint makes its own, and the rule that values reach a query only as parameters still holds:

1. `filters.Apply` writes each new condition with a placeholder in place of each value, such as `{"created_at": {"$gte": {"$glintParam": 1}}}`. In `$expr`, it writes `{"$literal": {"$glintParam": 1}}`. The value itself goes in `Params`, as for SQL.
2. `source/mongodb` reads the text into BSON, and puts each parameter's value where its placeholder is, typed: a date, a string, an `int`, `long`, `double`, or `decimal`, or a `bool`. It's never written as text and read again, so a value can't become an operator.
3. A query that the person wrote with `$glintParam` in it can't be filtered, as SQL with `$1` can't.

A time grain's unit is still the one exception. Glint writes one of its own fixed words.

**Types.** BSON dates are single moments, like `timestamptz`, so date filters send moments, worked out in the connection's time zone. A number is sent as the field's own BSON type when the schema knows it, and otherwise as its written type. `source.Type` gets a `Double`.

### Glint database

One migration on `connections`:

- `kind` gets `mongodb`.
- `host` holds the address, and `username`, `database_name`, and `secret_encrypted` hold what they do for Postgres.
- New: `auth_database`, `tls_mode`, `read_from`, and `replica_set`, null for other kinds, with the check for each kind extended.
- `source_tables.kind` gets `collection` and `time_series`.
- `source_columns` gets `seen`, the share of sampled documents that have the field, null for other kinds. A field's types and their shares go in its `type`, such as `int 97%, string 3%`, so nothing else needs to change.

No new table, so `search/kinds.go` doesn't change.

### API

- `ConnectionKind` gets `MONGODB`. `Connection.mongodb` has the address, username, database, sign-in database, TLS, and Read from. `ConnectionInput.mongodb` has those and the password, which is empty when editing to keep the stored one.
- `TableKind` gets `COLLECTION` and `TIME_SERIES`. `Column` gets `seen`.
- `QueryService.ReadSteps`, hidden from AI apps, and `RunQueryRequest.stop_after_step`, which is refused for every kind but MongoDB. See "Reading steps".
- **`sql` becomes `query`.** Every `sql` field, such as `RunQueryRequest.sql`, `ChartInput.sql`, and `FindFiltersRequest.sql`, gets a `query` field with a new number, and is marked `[deprecated = true]`. `FilterTarget.written_sql` gets `written_query` in the same way.
  - In requests, the server uses `query`, and `sql` only when `query` is empty.
  - In answers, the server fills in both with the same text, so clients built against `sql` keep reading it.
  - The website moves to `query` everywhere in the same step, and a lint check refuses new uses of the deprecated fields in `website/src`.
  - MCP tools leave deprecated fields out of what they take and what they return. This is a change to the generator, so AI apps see only `query`, and each query's text isn't sent to them twice. AI apps read the tools afresh in every conversation, so they need no old field.
  - The Glint database's `sql` columns keep their names. They're never seen outside the server, and renaming them would only add a migration.

### Website

- `MongoFields.tsx` for the form, beside `PostgresFields.tsx` and `BigQueryFields.tsx`. Reading a pasted connection string happens in the browser. The password stays in the form, and never in Redux.
- The editor uses `@codemirror/lang-json`, which is already installed, with suggestions from the synced schema. Formatting works on the editor's own syntax tree, so values are never read as numbers.
- `resolve.ts` adds MongoDB's date and number types.
- `countInSql.ts` gets the pipeline's version.
- **The Multi-step aggregates switch** is a Mantine `Switch` in `ConnectionPanel.tsx`, shown only for a MongoDB connection, and kept in `localStorage`.
- **Steps** are a strip in `features/query`, in the header above the query, built from Mantine's `Button`, `Menu`, and `Popover`, and following [Lift](../design-system/lift.md) and [Icon buttons](../design-system/icon-buttons.md). Its forms are in a popover under the step, with fields from `ReadSteps`. A chart's steps are never in Redux apart from its query.

### Testing

MongoDB runs locally, so unlike BigQuery, no stand-in is needed.

- **`make test`** starts a throwaway MongoDB as a one-member replica set, so sessions and Read from work as in production. Tests run on 5.0, the oldest supported, and on the newest, as for Postgres.
- **Reading and rewriting** are fixture tests, as for SQL: queries with the targets and time grains expected, and queries with values and the query expected after.
- **Against a real MongoDB:** read-only, cancelling, limits, results of every BSON type, mixed and missing fields, filters across a change of clocks, the time grain, value lists, segments, and schema sampling that keeps no values.
- **End to end:** `e2e` adds a MongoDB beside its source Postgres, with documents to match. Journeys add a MongoDB connection, query it, make and save a chart, filter it on a dashboard, and switch its time grain. A journey for steps checks that there's no strip until **Multi-step aggregates** is switched on, then builds a chart with the query hidden: a Match, a Group by customer and month, a second Group by month with an average, and a Sort. It checks the results after the first Group, removes a step and undoes it, saves, and filters the saved chart by the Match's date. Existing tests don't change.
- **Steps:** fixture tests that the server reads each stage into its summary and form, and the fields that come out of it. Website tests that each form writes the stage expected, and reads back what it wrote. A test that a value typed with quotes, `$`, or `{` stays a value in the JSON.
- **Atlas** is checked by hand, on a free cluster, for what differs there: `mongodb+srv://`, TLS, and the IP access list.

### Docs to update with the build

- `CLAUDE.md`'s rules say "SQL" where they mean any query. The rule on filter values also gets MongoDB's placeholders, and the rule on logging also covers pipelines.
- `docs/technical-requirements.md`, and the MCP server's instructions, which still say only PostgreSQL.

## Build Order

Each step is its own branch.

1. (Done) **Test first.** See "What the tests found". Atlas is still to check by hand.
2. (Done) **Query, not SQL.** `query` beside every `sql` field, the server preferring it, the website moved to it, and MCP tools leaving deprecated fields out. Postgres and BigQuery work exactly as before, and existing AI apps get `query`.
3. (Done) **Room for three.** The language for each kind, in the server and the website, with Postgres and BigQuery working exactly as before. No MongoDB yet.
4. (Done) **Connecting.** The migration, the form and the connection string, the options it accepts, Test connection, the client, and schema sampling.
5. (Done) **Querying.** Reading and checking pipelines, running, limits, cancelling, errors, results, the editor, every chart type, and Analyze. MongoDB is usable from here, without filters.
6. (Done) **Filters.** Finding and reading `$match` conditions, placeholders, rewriting, text value lists, and dashboards.
7. (Done) **Time grain.** `$dateTrunc`.
8. (Done) **Steps.** The Multi-step aggregates switch, `ReadSteps`, the strip, adding, removing, and moving steps, the results after a step, and the forms for Group, Match, Sort, and Limit, with stacked Groups. It comes after filters and time grain, so that the steps' Matches and Groups are found as those from the start.
9. (Done) **Context and AI apps.** Segments, hints, and metrics. The tools' descriptions, the instructions, and `create_connection`.

## Acceptance Criteria

- [x] An admin can add a MongoDB connection by pasting a connection string or filling in the fields, and sees its collections without reloading.
- [x] Each problem with the address, password, TLS, version, or kind of server shows its own message, and nothing is saved.
- [x] A connection string with an option that names a file, or a sign-in other than SCRAM, is refused, and the option is named.
- [x] The password isn't readable in the Glint database, and isn't in API responses, logs, or Redux. Changing the address needs it again.
- [x] Collections, nested fields, fields in arrays, mixed types, and validators are listed as described. Sampling keeps no values, and an object keyed by data is one field.
- [x] A pipeline returns correct results, including `long` above 2^53, `decimal`, dates, ObjectIds, missing fields, mixed types, and `$group`'s object `_id` as columns.
- [x] `$out`, `$merge`, server-side JavaScript, server stages, and stages Glint doesn't know are refused, also inside `$lookup`, `$unionWith`, and `$facet`.
- [x] Cancelling, and the time limit, stop the query in MongoDB.
- [x] Every chart type works on MongoDB results, and so does Analyze.
- [x] Date, text, number, and true or false filters work on charts and dashboards, in `$match`, in `$expr`, in `$lookup`, `$unionWith`, and `$facet` pipelines, and after `$group`.
- [x] A filter's value reaches MongoDB only as a typed value. A test shows that a value like `{"$ne": null}` or `$password` is treated only as text.
- [x] "Before" and "None of" leave out documents without the field, in `$match` and in `$expr`.
- [x] Fields with mixed types, dates as strings, arrays, and ObjectIds get no filter, and the Filters tab says why.
- [x] A time grain changes `$dateTrunc`'s unit, and only `"startOfWeek": "monday"` is read as a week.
- [x] Every `sql` field has a `query` beside it. Requests with only `sql` still work, answers have both, and AI apps see only `query`.
- [x] A MongoDB chart shows its query as one step until its editor switches **Multi-step aggregates** on in the Connection tab, and the choice stays for that person's next chart.
- [x] The strip above the query shows each stage as a step, in words, also while the query is hidden, and clicking one selects it in the query.
- [x] Steps can be added, removed, and moved, each as one change in the editor that one undo brings back and that enables Save.
- [x] The Group, Match, Sort, and Limit forms write the stages described, and reopen for any stage they can take whole, whoever wrote it.
- [x] Two Group steps in a row give, for example, the average per month of each customer's sum, and the second form offers the first's output fields.
- [x] The results after a step run the pipeline up to it, say so, and are never used by a saved chart's, a dashboard's, or a document's run.
- [x] A chart built only with steps has its Match conditions found as filters, and its Group by month as a time grain.
- [x] A value typed into a form stays a value in the JSON, whatever characters it has.
- [x] A segment on a collection can be checked and counted, and its condition is found in a query whatever the spacing or key order.
- [x] An AI app can add a MongoDB connection, query it, and make a chart, but can't change or delete it. The tools stay under 88 KB.
- [x] Someone without Can query on the connection can't query it or read its schema.
- [x] Pipelines, filter values, and results aren't logged, and nothing from MongoDB is kept beyond what Postgres keeps.
- [x] Everything on Postgres, BigQuery, and ClickHouse connections works as before, and all existing tests pass.

## Decisions

Confirmed on December 27, 2026:

1. **A query is an aggregation pipeline, in JSON.** The other ways would be the shell's JavaScript syntax, which people paste from tutorials and Compass, but which needs a hand-written parser, or MongoDB's SQL, which only Atlas has. With JSON, Glint reads queries with standard tools, and AI apps write it well.
2. **The API says `query`, not `sql`,** for every kind of connection. The `sql` fields stay beside the new ones for clients built against them, and `query` wins. AI apps see only `query`. It's step 2, on its own branch, before anything for MongoDB.
3. **Steps are a view of the query, not a model of their own.** Nothing about them is stored, so a step written by hand and one made with a form are the same, and the JSON can't disagree with the steps. A chart could instead keep its steps as their own config and write the pipeline from them, as Metabase's editor does, but then a query edited by hand couldn't be shown as steps.
4. **Steps are in the strip above the query,** so it's clear that a query has several stages, and people can move back and forth between them. They're shown once **Multi-step aggregates** is switched on in the Connection tab. Until then, a query is one step.
5. **No switching a step off.** MongoDB's Compass can switch a stage off and keep it. In Glint, what runs should be what the query says, so a step is removed and brought back with undo. **See the results after a step** covers checking one while building.

Proposed, and taken unless changed:

6. **The schema comes from 1,000 sampled documents,** and keeps names, types, and how often each is seen. More is slower on large collections, and fewer misses rare fields.
7. **Read from a secondary to start with,** so Glint doesn't load the server that takes the application's writes. Results can then be a few seconds behind.
8. **One client is kept for each connection,** unlike Postgres's connection for each query, because signing in on Atlas takes longer than many queries.
9. **MongoDB 5.0 is the oldest supported,** since `$dateTrunc`, `$dateSubtract`, and `$getField` came with it.
10. **Glint stays silent on dates stored as strings.** Offering them when every sampled value has one ISO format could come next.
11. **Objects become columns by path,** so `$group`'s `_id` can be charted without a `$project`.
12. **"None of" leaves out documents without the field,** to match SQL, rather than MongoDB's own `$nin`, which keeps them.
13. **The Multi-step aggregates switch is each person's own,** kept in their browser, rather than saved with each chart or set for a whole connection by an admin.
14. **Forms for four steps,** Group, Match, Sort, and Limit, which most charts need. Others can follow, starting with Unwind and Look up.
15. **Steps are only for MongoDB in this pass.** Showing SQL's CTEs as steps could come later, as its own spec.
