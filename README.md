# Glint

AI-first analytics for small and medium businesses.

## Run it locally

You need Go, Node, Docker, and the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) with desktop app integration turned on.

```sh
make install
make secrets   # first time only: creates a "Glint" vault in 1Password
make dev
```

Then open http://localhost:1228.

See [CLAUDE.md](CLAUDE.md) for the other commands and [docs/](docs/) for what we're building.
