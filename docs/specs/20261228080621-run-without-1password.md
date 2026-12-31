# Run without 1Password

Status: Built, except trying the image build in Docker, which waits until Glint is about to be open sourced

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
./make-secrets.sh
docker compose up --detach --build
docker compose exec glint /glint setup-link
```

`make-secrets.sh` writes `.env`, and refuses to replace one, since that would lose the key. It uses only what every Mac and Linux has, and on Windows it runs in Docker.

The steps are in [self-host/README.md](../../self-host/README.md), which the main README links to.

- **Images travel through Glint,** never directly from the bucket. Glint can do this already, as a choice in Settings › Content. Browsers then never need to reach the bucket, so it needs no port, address, or certificate of its own.
- **`GLINT_IMAGES_THROUGH_GLINT=true`** is new, and `compose.yaml` sets it. Images start as "Directly from the bucket", which can't work here. While it's set, Settings › Content says that images travel through Glint, and offers no choice. The Content-Security-Policy then leaves out the bucket's address.
- **The bucket's health check** also asks SeaweedFS whether it can store a file, at `/dir/assign` on its port 9333. In a trial, it said it was healthy a few seconds before it could, and Glint then reported the bucket as down.
- **SeaweedFS is known by name,** with `-ip=images`, since its address changes when its container is replaced.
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
| `scripts/with-dev-env.sh` | New |
| `self-host/`: `compose.yaml`, `make-secrets.sh`, `glint.env.example`, and `README.md` | New |
| `dev.env` | Fixed local values, and comments without 1Password |
| `Makefile` | `dev` and `sign-in-link` use the new script, `test-bigquery` runs the tests itself, and `secrets` goes |
| `scripts/setup-secrets.sh`, `scripts/test-bigquery.sh` | Removed |
| `Dockerfile` | `GOGC=25` for the build |
| `backend/internal/config`, `backend/internal/settings`, `proto/`, and Settings › Content | `GLINT_IMAGES_THROUGH_GLINT` |
| `backend/internal/database` | Checks Postgres's version before migrating |
| `README.md` | What each needs, and a link to `self-host/README.md` |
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
- Everything included, with the README's commands: it was up in 7 seconds once built. An Admin made with a passkey, a saved connection, and an image all survived `docker compose down`, and then a restore after everything was deleted.
- Only Glint: that backup moved to a Postgres 15 with another username and to another bucket, with its saved passwords and image. It also ran without a bucket. Without a key, with part of a bucket's settings, or on Postgres 14, it stops and says why.
- Glint's own tests, other than those of customers' databases, give the same results on Postgres 15 as on 18.
- SeaweedFS starts again on its old volume after its container is replaced, and passes Glint's check at once with the health check above.
- Glint sets up an empty Postgres 18 as an ordinary user who owns the database.

These used a server compiled outside Docker. Not tried: building the image with `GOGC=25` in Docker, Postgres 16 and 17, Linux, or Windows.

## Not in this

- **Running development inside Docker.** Go and Node are fine to need.
- **Publishing an image.** See Before open sourcing.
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
- [x] An image added to a document shows in the browser, with only port 1228 open.
- [x] Data, images, and saved passwords survive `docker compose down` and a new container.

Self-hosting, only Glint:

- [x] With `glint.env` filled in, one container runs, and uses a Postgres and a bucket started separately.
- [x] With the bucket's settings removed, everything but images works.
- [x] It works on Postgres 15 and 18. On 14 it says it needs 15, and leaves the database empty.
- [x] A backup from everything included moves to it, with saved passwords and images.

Self-hosting, either way:

- [x] Without a secret, it doesn't start, and says which is missing.
- [x] Restoring a backup where there's nothing brings back everything, images and saved passwords included.
- [x] While `GLINT_IMAGES_THROUGH_GLINT` is set, no one can choose the other way, and an end-to-end test covers it.
- [ ] The image builds with 8 GB of memory for Docker, and nothing else running.

Both:

- [ ] `make check` and `make scan` pass, with the existing end-to-end tests unchanged.

The rest is checked by hand. The end-to-end tests cover Glint itself, not how it's started.

Why some aren't ticked:

- **Developing:** `make dev` printed a setup link on a fresh copy, but `make install` wasn't run there and nobody opened the link. Two clones were shown to use the same key, not to open the same connection. `make sign-in-link` was tried only with an email nobody has, and `make test-bigquery` only without a key.
- **Self-hosting:** both wait for the image, below.
- **`make check`:** every part passed on its own, other than `TestClickHouseGivesTheSameRows`, for the reason below. `make scan` hasn't been run since.

## Build Order

1. **Develop without 1Password,** on the branch `run-without-1password`, with an `internal` release note.
2. **Self-host with only Docker,** on the branch `self-host`, with an `added` one.

## Decisions

1. **Only self-hosting is limited to Docker.** Development goes on needing Go and Node. (Confirmed.)
2. **The local encryption key is generated on the first run and passed in the environment.** It's kept in a file, which is fine for development. (Confirmed.)
3. **Self-hosting comes with an image bucket,** in a container of its own, as Postgres is.
4. **Glint also runs by itself,** with a Postgres and bucket that someone already has. (Confirmed.)

## Before open sourcing

What's left, in order:

1. **Build the image in Docker,** with `docker compose up --detach --build` in `self-host/`. Nobody has built it since `GOGC=25` was added to the `Dockerfile`. If it runs out of memory, see the table below.
2. **Follow [self-host/README.md](../../self-host/README.md) from start to end,** on a computer that has only Docker, and best on Linux, where most people will host it.
3. **Try what the README says but nobody has tried:**
   - a proxy with HTTPS in front of Glint, with `GLINT_BASE_URL` and `GLINT_TRUSTED_PROXIES`, and that the audit log then has people's own addresses
   - upgrading with `git pull` and `--build`, from a version with fewer migrations
   - `--add-host host.docker.internal:host-gateway` on Linux
   - `make-secrets.sh` through Docker on Windows
4. **Decide whether to publish an image.** Otherwise, everyone who hosts Glint builds it, with about 5 GB of free memory. If one is published, `self-host/compose.yaml` names it instead of `build: ..`, and the README loses its paragraph on building.

### How much memory the build takes

The Go compiler's peak for `go-googlesql`, one file of 11 MB, measured for Linux on arm64:

| Settings | Peak |
|---|---|
| Go's defaults | 6.3 GB |
| `GOGC=25`, in the `Dockerfile` now | 4.6 GB |
| `GOGC=25` and `-gcflags="github.com/goccy/go-googlesql=-l"`, without inlining | 3.9 GB |
| `GOGC=25` and `-gcflags="github.com/goccy/go-googlesql=-N -l"`, without optimizations | 3.3 GB |

- Everything else needs at most 2.6 GB at a time.
- With the last one, the whole server was built in a container limited to 3.4 GB. It would make reading BigQuery's SQL slower, by how much isn't known, so it's a last resort.
- When memory runs out, the build says `compile: signal: killed`, and Docker may stop other containers too. The tests' containers alone take about 3 GB, so stop them first. They hold only throwaway data, and `make test` starts them again.

### How it was tried

To try it again beside `make dev`, on a computer with little memory:

- Copy `self-host/` elsewhere, and in its `compose.yaml` change the project's name, the image's name, and the port, and remove `build`. Set `GLINT_BASE_URL` to the new port, since passkeys and links depend on it.
- Compile the server on the computer with `GOOS=linux CGO_ENABLED=0`, build the website, and put both in an image like the last stage of the `Dockerfile`.
- Use Playwright from `e2e/` as the person: `support/passkeys.ts` gives the browser a passkey device, so the setup link works without anyone there. Then add a connection and an image through the API, and check both after each step.

### Worth knowing

- **Losing the encryption key can't be undone.** Glint keeps working, but every saved password has to be entered again. That's why `make-secrets.sh` never replaces `.env`, and why Glint never makes a key for whoever hosts it.
- **`weed mini` is the SeaweedFS mode for small deployments,** by its own description. An organization with many images should use its own bucket.
- **Development's image bucket still says it's ready too early,** a few seconds after its container restarts. `compose.yaml` in the root has the old health check. If `make dev` ever says the image bucket failed its check, it works a moment later, and the check from `self-host/compose.yaml` would fix it.
- **Every clone on a computer shares development's database and key,** so changing either affects all of them.
- **`make test-bigquery` hasn't run against the real BigQuery** since its key moved to `GLINT_TEST_BIGQUERY_KEY`.

### Found along the way

Neither is part of this, and each needs a branch of its own:

- **"Last 3 months" can start a day late at the end of a month.** `resolve` in `backend/internal/filters/apply.go` counts back from now with Go's `AddDate`, which turns September 31 into October 1. Postgres and ClickHouse use September 30. It happens when the month it lands in is shorter, and `TestClickHouseGivesTheSameRows` fails on those days, as on December 31. It affects months, quarters, and years (from February 29). The other uses of `AddDate` there count days, or from the first of a month, so they're right.
- **A browser test sometimes fails:** "an admin adds an identity provider…" in `e2e/journeys/identity-providers.spec.ts`. It turns a provider off and waits for its row to say "Off", but the row's SCIM column says that already, so it can open the sign-in page too soon. Waiting for the message "Second SSO is off." would fix it. Changing a test needs asking first.
