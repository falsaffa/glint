# Glint

AI-first analytics for small and medium businesses.

## Run it locally

You need Go, Node, Docker, and the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) with desktop app integration turned on.

```sh
make install
make secrets   # creates a "Glint" vault in 1Password and registers Glint with PocketID
make dev
```

The first time:

1. Open http://localhost:1411/setup and create your local PocketID account with a passkey.
2. Open http://localhost:1228 and sign in with PocketID.

Run `make secrets` again whenever `dev.env` gains a secret, or if you delete PocketID's Docker volume.

See [CLAUDE.md](CLAUDE.md) for the other commands and [docs/](docs/) for what we're building.
