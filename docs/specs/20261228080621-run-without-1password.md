# Run without 1Password

Status: Building. Step 1 is built

## Goal

- **Developing Glint** needs Go, Node, and Docker, and never 1Password.
- **Self-hosting Glint** needs only Docker, in either of two ways:
  - **Everything included:** Glint comes with its own Postgres and image bucket, already connected.
  - **Only Glint:** one container, pointed at a Postgres and an S3-compatible bucket that someone already has.

## Today

- `make dev` runs through `op run`, so it needs the 1Password CLI, its desktop app, and a "Glint" vault made by `make secrets`. `make sign-in-link` and `make test-bigquery` need them too.
- Glint has a Docker image, but nothing in the repo or README says how to run it with a database.

1Password supplies these secrets, and only two protect something real:

| Secret | Protects | Instead |
|---|---|---|
| Local encryption key | Passwords of the databases a developer connects, which can be real | Made on the first `make dev` |
| Local Postgres password | The local Glint database | A fixed, made-up value in `dev.env`, as the tests' database has |
| Image bucket's key and secret | Images in local documents | The same |
| BigQuery test key | A real Google Cloud project | Whoever runs `make test-bigquery` supplies it |

## Requirements

### Developing

```sh
make install
make dev
```

- The first `make dev` makes a random encryption key, and gives it to Glint as `GLINT_ENCRYPTION_KEY`. Nothing asks for it, and it's never printed.
- Every later `make dev`, and every clone or worktree on the computer, uses the same key. They share one local database, so a second key couldn't read the passwords in it.
- Everything else about `make dev` stays: the server and website run directly on the computer, Postgres and the image bucket run in Docker, and the ports are the same.
- `make sign-in-link email=…` works as before.
- `make test-bigquery` takes the key from `GLINT_TEST_BIGQUERY_KEY`, and says so if it isn't set. It can still come from 1Password, or from anywhere else:

  ```sh
  GLINT_TEST_BIGQUERY_KEY="$(op read 'op://…')" make test-bigquery
  ```

### Self-hosting

Both ways use the same Glint image, and differ only in their settings.

**Everything included:**

- Someone with Docker and a copy of the repo gets a running Glint, with its database and image bucket, from two commands and no other tools. One makes a file of secrets, and the other starts Glint.
- Only Glint's port 1228 is open, and only to the computer itself. The database's and the bucket's aren't.

**Only Glint:**

- One `docker run` starts Glint and nothing else.
- It needs a Postgres, and works without a bucket: documents then have no images. Any S3-compatible service will do.
- Images travel as an Admin chooses in Settings › Content, as now.
- On a Postgres that's too old, Glint stops before changing anything, and says which version it needs.

**Either way:**

- Glint doesn't start without its secrets, and says which is missing. It never makes an encryption key by itself: losing the key loses every saved password, so whoever runs Glint should know they have one, and back it up.
- The README covers both ways, how to choose, the setup link, backing up, upgrading, and putting it on a real address. That needs HTTPS, since browsers allow passkeys only there or on `localhost`.

## Design

### Developing

- `scripts/with-dev-env.sh` replaces `op run --env-file=dev.env --` in the `Makefile`. It loads `dev.env`, adds the encryption key, and runs the command it's given.
- The key is in `~/.config/glint/dev-encryption-key`, or under `XDG_CONFIG_HOME` if that's set, readable only by its owner. Outside the repo, it's shared by every clone, can't be committed, and survives `git clean`. If `GLINT_ENCRYPTION_KEY` is already set, that's used instead.
- `dev.env` stays, and holds no secrets. Its Postgres and bucket values are safe to commit: they only open services that listen on the computer itself.

### Self-hosting, everything included

`self-host/compose.yaml` runs three containers. Each does one thing, so Glint can be upgraded without touching what it stores:

| Service | |
|---|---|
| `glint` | The image from the `Dockerfile`, with `GLINT_BASE_URL` set to `http://localhost:1228` unless `.env` says otherwise |
| `postgres` | `postgres:18-alpine`, with its data in a volume |
| `images` | SeaweedFS, an open source S3-compatible server (Apache 2.0), with the images in a volume. Development and the tests use it already |

Its project name differs from development's, so the two never share a database.

```sh
cd self-host
docker run --rm postgres:18-alpine sh -c 'for n in GLINT_ENCRYPTION_KEY GLINT_DATABASE_PASSWORD GLINT_IMAGE_BUCKET_SECRET; do echo "$n=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d " \n")"; done' > .env
docker compose up --detach
docker compose exec glint /glint setup-link
```

The README warns not to run the second line again, since it replaces the key.

- **Images travel through Glint,** never directly from the bucket. Glint can do this already, as a choice in Settings › Content. Browsers then never need to reach the bucket, so it needs no port, address, or certificate of its own.
- **`GLINT_IMAGES_THROUGH_GLINT=true`** is new, and `compose.yaml` sets it. Images start as "Directly from the bucket", which can't work here. While it's set, Settings › Content says that images travel through Glint, and offers no choice.
- **The bucket's health check** also asks SeaweedFS whether it can store a file, at `/dir/assign` on its port 9333. In a trial, it said it was healthy a few seconds before it could, and Glint then reported the bucket as down.
- **Backups** need the database, the images, and the encryption key. The README has the commands.

### Self-hosting, only Glint

```sh
docker build --tag glint .
docker run --detach --name glint --restart unless-stopped --env-file self-host/glint.env --publish 127.0.0.1:1228:1228 glint
docker exec glint /glint setup-link
```

`self-host/glint.env.example` is copied to `self-host/glint.env` first, and filled in:

```sh
# Where people open Glint. It has to be https, or http://localhost.
GLINT_BASE_URL=https://glint.example.com

# At least 32 random characters. Back it up: without it, saved passwords are lost.
GLINT_ENCRYPTION_KEY=

# Your Postgres, version 15 or newer.
GLINT_DATABASE_URL=postgres://glint@db.example.com:5432/glint?sslmode=verify-full
GLINT_DATABASE_PASSWORD=

# Your S3-compatible bucket, for images in documents. Set all five, or remove them.
GLINT_IMAGE_BUCKET_ENDPOINT=https://s3.us-east-1.amazonaws.com
GLINT_IMAGE_BUCKET=
GLINT_IMAGE_BUCKET_REGION=us-east-1
GLINT_IMAGE_BUCKET_KEY_ID=
GLINT_IMAGE_BUCKET_SECRET=
```

- **Glint has all these settings already.** What's new is the example file, the check of Postgres's version, and the README.
- **Postgres 15 or newer:** older ones don't have `NULLS NOT DISTINCT`, which two migrations use. Today, Glint on Postgres 14 stops partway through its migrations with a syntax error.
- **The database needs nothing special:** an empty database, and an ordinary user who owns it. Glint makes its own tables.
- **A Postgres or bucket on the same computer** is at `host.docker.internal`, not `localhost`, which inside a container is the container. On Linux, that also needs `--add-host host.docker.internal:host-gateway`.
- **Using only one of your own,** such as your Postgres with the included bucket, isn't a third way to support. Someone can edit a copy of `compose.yaml` for it.
- **Moving from everything included to only Glint** means restoring a backup into the new Postgres and bucket, and keeping the same encryption key.

### Building the image

It takes a lot of memory. Compiling the BigQuery SQL parser takes 6.3 GB, and Docker with 8 GB in all ran out in a trial. Setting `GOGC=25` in the `Dockerfile` lowers that to 4.6 GB, with the same result. Publishing an image would mean nobody has to build it.

### Files

| File | Change |
|---|---|
| `scripts/with-dev-env.sh`, `self-host/compose.yaml`, `self-host/glint.env.example` | New |
| `dev.env` | Fixed local values, and comments without 1Password |
| `Makefile` | `dev` and `sign-in-link` use the new script, `test-bigquery` runs the tests itself, and `secrets` goes |
| `scripts/setup-secrets.sh`, `scripts/test-bigquery.sh` | Removed |
| `Dockerfile` | `GOGC=25` for the build |
| `backend/internal/config`, `backend/internal/settings`, `proto/`, and Settings › Content | `GLINT_IMAGES_THROUGH_GLINT` |
| `backend/internal/database` | Checks Postgres's version before migrating |
| `README.md` | What each needs, and a section on both ways to self-host |
| `CLAUDE.md` | The commands, and the rule below |
| `docs/technical-requirements.md` | The line that says secrets come from 1Password and are never written to disk |
| `.gitignore` | Its comment, and `glint.env`, which holds secrets |
| Specs for [documents](20261225120216-documents.md) and [BigQuery](20261223090126-bigquery-connections.md) | What they say about 1Password |

The rule "Secrets come from 1Password. `dev.env` holds only `op://` references" becomes:

> Developing Glint needs no secret from anyone. `dev.env` holds only made-up values for services on the computer itself. The local encryption key is made on the first `make dev` and kept outside the repo. Any other secret comes from the environment of whoever runs the command. Never commit one.

### Moving an existing local Glint

Once, on a computer that has one. It keeps everything, saved passwords included:

```sh
mkdir -p ~/.config/glint
(umask 077; op read "op://Glint/local-encryption-key/password" | tr -d '\n' > ~/.config/glint/dev-encryption-key)
docker compose --profile dev exec postgres psql -U glint -c "ALTER USER glint PASSWORD 'only-for-development'"
```

Every clone on the computer shares that database, so `make dev` then stops working in clones and branches without this change, until they have it.

## Tried

- `make dev` in a fresh copy, with `op` replaced by one that fails, starts Glint and prints its setup link. A second start uses the same key, and five at once make only one.
- The move above, on a local Glint with data. The old key opened every saved password, and people, charts, and images were all there.
- The self-hosting commands start Glint and print its setup link. This used an image already on the computer from December 23, on another port, without a bucket.
- SeaweedFS starts again on its old volume after its container is replaced, and passes Glint's check at once with the health check above.
- Glint sets up an empty Postgres 18 as an ordinary user who owns the database, and fails on Postgres 14.

Not tried: Postgres 15 to 17, images through Glint with this setup, building the image with `GOGC=25` in Docker, Linux, or Windows.

## Not in this

- **Running development inside Docker.** Go and Node are fine to need.
- **Publishing an image,** which waits for the first release.
- **HTTPS or scheduled backups** that come with the self-hosted Glint.

## Acceptance Criteria

Developing:

- [ ] On a computer without 1Password, `make install` and `make dev` on a fresh clone print a setup link that leads to a working Admin.
- [ ] A second clone opens a connection that was saved in the first.
- [x] The key is in no output and not in the repo, and only its owner can read its file.
- [x] An existing local Glint keeps its data and saved passwords after the move above.
- [ ] `make sign-in-link` works, and so does `make test-bigquery`, which explains itself without a key.
- [x] Outside `docs/`, nothing in the repo runs `op` or has an `op://` reference.

Self-hosting, everything included:

- [ ] On a computer with only Docker, the README's commands lead to a working Admin.
- [ ] An image added to a document shows in the browser, with only port 1228 open.
- [ ] Data, images, and saved passwords survive `docker compose down` and an upgrade to a newer image.

Self-hosting, only Glint:

- [ ] With `glint.env` filled in, one container runs, and uses a Postgres and a bucket started separately.
- [ ] With the bucket's settings removed, everything but images works.
- [ ] It works on Postgres 15 and 18. On 14 it says it needs 15, and leaves the database empty.
- [ ] A backup from everything included moves to it, with saved passwords and images.

Self-hosting, either way:

- [ ] Without a secret, it doesn't start, and says which is missing.
- [ ] Restoring a backup on another computer brings back everything, images and saved passwords included.
- [ ] While `GLINT_IMAGES_THROUGH_GLINT` is set, no one can choose the other way, and an end-to-end test covers it.
- [ ] The image builds with 8 GB of memory for Docker, and nothing else running.

Both:

- [ ] `make check` and `make scan` pass, with the existing end-to-end tests unchanged.

The rest is checked by hand. The end-to-end tests cover Glint itself, not how it's started.

## Build Order

1. **Develop without 1Password,** on the branch `run-without-1password`, with an `internal` release note.
2. **Self-host with only Docker,** on the branch `self-host`, with an `added` one.

## Decisions

1. **Only self-hosting is limited to Docker.** Development goes on needing Go and Node. (Confirmed.)
2. **The local encryption key is generated on the first run and passed in the environment.** It's kept in a file, which is fine for development. (Confirmed.)
3. **Self-hosting comes with an image bucket,** in a container of its own, as Postgres is.
4. **Glint also runs by itself,** with a Postgres and bucket that someone already has. (Confirmed.)

## Decisions to Confirm

1. **Self-hosters build the image themselves for now,** which needs about 5 GB of free memory. Publishing it is the real fix, once there's a release.
