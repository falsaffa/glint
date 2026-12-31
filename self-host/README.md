# Host Glint yourself

You need only [Docker](https://docs.docker.com/get-started/get-docker/), and a copy of this repo. There are two ways:

| | Everything included | Only Glint |
|---|---|---|
| Choose it if | You want Glint running quickly | You have a Postgres, and perhaps a bucket, that you look after already |
| Runs | Glint, Postgres, and SeaweedFS for images | Glint |
| You set up | Nothing | A database, and a bucket if you want images in documents |

Until there's a ready-made image, Docker builds Glint on your computer. That takes a few minutes the first time, and about 5 GB of memory. In Docker Desktop, you set how much Docker has in **Settings › Resources**.

## Everything included

```sh
cd self-host
./make-secrets.sh
docker compose up --detach --build
docker compose exec glint /glint setup-link
```

Open the link, enter your name and email, and create a passkey. You're the first Admin, and Glint is at http://localhost:1228.

`make-secrets.sh` writes three random secrets to `.env`. **Keep a copy of that file somewhere safe.** On Windows, run it with Docker:

```sh
docker run --rm --volume "${PWD}:/self-host" postgres:18-alpine sh /self-host/make-secrets.sh
```

Any other [setting](glint.env.example) can go in `.env` too, such as `GLINT_BASE_URL`. Run `docker compose up --detach` after changing it.

### Back it up

You need the database, the images, and `.env`. Glint is off for a moment, so that they match.

```sh
mkdir -p backup
docker compose stop glint images
docker compose exec -T postgres pg_dump --username glint --format custom glint > backup/glint.dump
docker compose run --rm -T --no-deps --entrypoint tar images -C /data -c . > backup/images.tar
cp .env backup/.env
docker compose up --detach
```

Keep the backup somewhere else, and safe: with `.env`, it can read the passwords saved in Glint.

### Restore it

On a computer that hasn't run Glint this way, or after deleting what's there with `docker compose down --volumes`:

```sh
cp backup/.env .env
docker compose up --detach --wait postgres
docker compose exec -T postgres pg_restore --username glint --dbname glint < backup/glint.dump
docker compose run --rm -T --no-deps --entrypoint tar images -C /data -x < backup/images.tar
docker compose up --detach --build
```

### Upgrade it

Back it up, read the [release notes](../docs/releases/), and then:

```sh
git pull
docker compose up --detach --build
```

## Only Glint

You need an empty database on **Postgres 15 or newer**, and a user who owns it. Glint makes its own tables. For images in documents, you also need a bucket on any S3-compatible service, and a key that can use only that bucket.

```sh
docker build --tag glint .
cp self-host/glint.env.example self-host/glint.env
```

Fill in `self-host/glint.env`, then:

```sh
docker run --detach --name glint --restart unless-stopped --env-file self-host/glint.env --publish 127.0.0.1:1228:1228 glint
docker exec glint /glint setup-link
```

If it doesn't start, `docker logs glint` says which setting is wrong.

- **A Postgres or bucket on the same computer** is at `host.docker.internal`. On Linux, also add `--add-host host.docker.internal:host-gateway` to `docker run`. Browsers may not know that name, so for a bucket there, set `GLINT_IMAGES_THROUGH_GLINT=true`.
- **Images go straight between browsers and the bucket,** which then has to accept uploads from Glint's address. **Settings › Content** checks that, gives you the rule to add, and can send images through Glint instead.
- **Back up** the database and the bucket as you do your others, and `glint.env`.
- **To upgrade,** back up, get the new version with `git pull`, build again, run `docker rm --force glint`, and run the `docker run` line again. Glint keeps nothing in its container.

### Move here from everything included

1. Back it up, as above.
2. Fill in `glint.env`, with the same `GLINT_ENCRYPTION_KEY` as in `.env`.
3. Restore the database into your own, as the user in `glint.env`. Add `--no-owner`, since that user may have another name:

   ```sh
   docker run --rm --interactive postgres:18-alpine pg_restore --no-owner --dbname "postgres://glint:password@db.example.com:5432/glint" < backup/glint.dump
   ```

   If yours is older than Postgres 18, it may say it ignored an error about `transaction_timeout`, which does no harm.

4. Copy the images to your bucket. In `self-host`, with Glint's own still running:

   ```sh
   docker run --rm --network glint-self-hosted_default \
     --env RCLONE_CONFIG_OLD_TYPE=s3 --env RCLONE_CONFIG_OLD_PROVIDER=SeaweedFS \
     --env RCLONE_CONFIG_OLD_ENDPOINT=http://images:8333 --env RCLONE_CONFIG_OLD_ACCESS_KEY_ID=glint \
     --env RCLONE_CONFIG_OLD_SECRET_ACCESS_KEY="$(sed -n 's/^GLINT_IMAGE_BUCKET_SECRET=//p' .env)" \
     --env RCLONE_CONFIG_NEW_TYPE=s3 --env RCLONE_CONFIG_NEW_PROVIDER=Other \
     --env RCLONE_CONFIG_NEW_ENDPOINT=https://s3.us-east-1.amazonaws.com --env RCLONE_CONFIG_NEW_REGION=us-east-1 \
     --env RCLONE_CONFIG_NEW_ACCESS_KEY_ID=… --env RCLONE_CONFIG_NEW_SECRET_ACCESS_KEY=… \
     rclone/rclone copy --s3-no-check-bucket old:glint/images new:your-bucket/images
   ```

5. Run `docker compose down`, then start Glint alone.

## Put it on a real address

Browsers allow passkeys only over HTTPS, or on `localhost`. So for others to use Glint:

1. Put a proxy that handles HTTPS, such as [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy), in front of `127.0.0.1:1228`, on the same computer.
2. Set `GLINT_BASE_URL` to its address, such as `https://glint.example.com`. Do this before anyone makes a passkey, since passkeys belong to one address.
3. Set `GLINT_TRUSTED_PROXIES=172.16.0.0/12, 192.168.0.0/16`, so the audit log has people's own addresses rather than Docker's. Only the proxy can reach Glint's port, so nobody else can pretend to be it.

AI apps then connect at `/mcp` on the same address.
