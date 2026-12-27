---
kind: added
---

**ClickHouse** is a third kind of database that Glint connects to, beside Postgres and BigQuery: a server of your own from version 24.8, or ClickHouse Cloud. Add one in Settings › Connections with a host, a username, and a password. Its SQL runs as in ClickHouse, including `SETTINGS` at the end, `WITH ROLLUP`, and `WITH TOTALS`, whose row is shown apart under the others. Every type of chart and filter works on it, on charts, dashboards, and documents. Time grains and context don't yet.
