---
kind: security
---

**Linking an identity provider account** can now be started only by the person themselves, from their Account page, and finished only in their own browser. Before, someone with an account at the same provider could, in some setups, get it linked to another person's Glint account, and then sign in as them.

- **Check who linked what.** In Settings › Audit log, look for entries that say someone linked their account at a provider. If one isn't theirs, they can unlink it on their Account page.
- **Cookies belong to Glint alone.** Over HTTPS, browsers now accept Glint's cookies only from Glint's own address, and are told to never use plain HTTP for it.
- **Upgrading signs everyone out once**, on a Glint that's served over HTTPS. They sign in again as usual.
