---
kind: security
---

**A Postgres password** now goes only to a server whose certificate Glint has checked. A server can ask for a hash of the password or for the password itself, and Glint used to send either. Now it sends the password itself only when a connection's SSL is set to Verify. In the other modes it answers only with a hash, and says why it didn't connect to a server that wants more.

- **New connections start on Require**, which always uses SSL. They used to start on Prefer, which goes without when the server doesn't offer SSL. Connections you already have keep their mode, so consider moving those on Prefer to Require, in Settings › Connections.
- **Most servers need nothing changed.** Postgres asks for a hash unless it's set up otherwise.

## Before you upgrade

If a Postgres server asks for the password itself, Glint stops connecting to it unless its connection's SSL is Verify. That's a server with the `password` method in its `pg_hba.conf`, one that checks passwords with LDAP, PAM, or RADIUS, or a pooler such as PgBouncer set to plain passwords. Set that connection's SSL to Verify, which needs a certificate from an authority that Glint's machine trusts, or have the server use `scram-sha-256`.
