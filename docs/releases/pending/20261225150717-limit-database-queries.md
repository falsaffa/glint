---
kind: added
---

**Queries at once** limits how many queries Glint runs at the same time on a Postgres database, however many people have dashboards open. The others wait their turn, and whoever has the fewest running goes next. It's 8 for every Postgres connection, including those you already have, and an Admin can change it in the connection's settings. **Test connection** warns if the database allows fewer connections than that. BigQuery has no such limit, since Google lines up its queries itself.
