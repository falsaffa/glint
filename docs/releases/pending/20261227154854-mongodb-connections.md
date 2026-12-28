---
kind: added
---

**Admins can add a MongoDB connection,** on MongoDB 5.0 or later, including Atlas. Paste a connection string to fill in the form, or fill it in by hand. Glint reads one database, from a secondary when there is one, and checks the server's certificate unless an admin chooses otherwise. Options in a connection string that would make Glint read files on its own server, or sign in other than with a password, are refused by name. Test connection says when the address can't be reached, the password is wrong, TLS fails, the server is too old or isn't MongoDB, and when the user can change data or can't read any collections.

**The schema lists each collection's fields,** read from a sample of up to 1,000 documents, or from its validator. Nested fields are listed by path, and each field shows its types and how many of the sampled documents have it. No values are kept. Querying MongoDB comes in a later version.
