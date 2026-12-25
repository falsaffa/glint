---
kind: added
---

**Dashboards keep their results for a while,** so people who open one at about the same time share them, instead of each asking your database again. It's 15 minutes, for Glints you already have too. An Admin can choose up to 24 hours, or turn it off, in **Settings › General**. Anyone who can edit a dashboard can give it a time of its own, or none, with its new **Settings** button.

A dashboard says how old its results are, and **Refresh** always gets the latest, for everyone. AI apps are told how old a dashboard's numbers are, and can ask for new ones. The audit log says when someone saw a result that was kept.

Results are kept only in Glint's memory, never in its database, and are gone when it restarts. They take at most 256 MB, which `GLINT_CACHE_MAX_BYTES` changes.
