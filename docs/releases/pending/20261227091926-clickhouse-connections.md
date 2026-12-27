---
kind: added
---

**ClickHouse** is a third kind of database that Glint connects to, beside Postgres and BigQuery: a server of your own from version 24.8, or ClickHouse Cloud. Add one in Settings › Connections with a host, a username, and a password. Its SQL runs as in ClickHouse, including `SETTINGS` at the end, `WITH ROLLUP`, and `WITH TOTALS`, whose row is shown apart under the others. Every type of chart, filter, and time grain works on it, on charts, dashboards, and documents, and so does context: segments, metrics, and notes about tables. AI apps can use it too, and are told what's different about its SQL.
