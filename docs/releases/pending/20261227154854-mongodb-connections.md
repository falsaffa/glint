---
kind: added
---

**Admins can add a MongoDB connection,** on MongoDB 5.0 or later, including Atlas. Paste a connection string to fill in the form, or fill it in by hand. Glint reads one database, from a secondary when there is one, and checks the server's certificate unless an admin chooses otherwise. Options in a connection string that would make Glint read files on its own server, or sign in other than with a password, are refused by name. Test connection says when the address can't be reached, the password is wrong, TLS fails, the server is too old or isn't MongoDB, and when the user can change data or can't read any collections.

**The schema lists each collection's fields,** read from a sample of up to 1,000 documents, or from its validator. Nested fields are listed by path, and each field shows its types and how many of the sampled documents have it. No values are kept.

**Charts can query MongoDB,** with an aggregation pipeline on one collection, written as JSON. Every kind of chart and Analyze work on the results. Objects such as `$group`'s `_id` become a column for each field, a missing field is null, and long numbers, decimals, dates, and ObjectIds keep every digit. Glint runs only stages that read: it refuses `$out`, `$merge`, JavaScript on the server, and stages that show other people's queries, and says where they are. A query pasted from MongoDB's shell is shown as JSON. The time limit and cancelling stop the query in MongoDB too. The editor lays the JSON out, suggests collections, fields, and stages, and **Count in the query** adds the stages that count each value. Filters on MongoDB charts come in a later version.
