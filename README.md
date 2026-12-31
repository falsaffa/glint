<p align="center">
  <img src="website/public/favicon.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Glint</h1>

<p align="center">AI-first analytics for small and medium businesses.</p>

<p align="center">
  <img src="docs/images/dashboard.png" alt="A Glint dashboard of sales, with bar, line, and number charts">
</p>

## Host it yourself

You need only Docker. Glint comes with its own database and image storage, already connected:

```sh
cd self-host
./make-secrets.sh
docker compose up --detach --build
docker compose exec glint /glint setup-link
```

Open the link, enter your name and email, and create a passkey. You're the first Admin, and Glint is at http://localhost:1228. Keep a copy of `self-host/.env`, which `make-secrets.sh` writes: without it, the passwords saved in Glint are lost.

[Host Glint yourself](self-host/README.md) has the rest: running Glint alone with your own Postgres and bucket, backing up and restoring, upgrading, and putting it on a real address with HTTPS.

## Using Glint

The [Help Center](docs/help-center/README.md) shows how to set up and use what Glint does:

- [Sign in with an identity provider](docs/help-center/sign-in-with-an-identity-provider.md)
- [Set up email](docs/help-center/set-up-email.md)
- [Behind a proxy](docs/help-center/behind-a-proxy.md)
- [Connect an AI app](docs/help-center/connect-an-ai-app.md)

## Develop it

You need Go, Node, and Docker.

```sh
make install
make dev
```

The first time, `make dev` prints a setup link. Open it, enter your name and email, and create a passkey: that makes you the local Glint's Admin.

If your local Glint was set up with PocketID, which it no longer uses, run `make sign-in-link email=you@example.com` and open the link to add a passkey.

The first `make dev` also makes an encryption key, which protects the passwords of the databases you connect, and says where it's kept. Every clone of Glint on your computer uses it. If you delete it, you have to enter those passwords again.

See [CLAUDE.md](CLAUDE.md) for the other commands and [docs/](docs/) for what we're building.

## License

Glint is source-available under the [Apache NON-AI License, Version 2.0](LICENSE), with the [Commons Clause](https://commonsclause.com/). You may use, change, and share it at no cost. You may not sell it, or a service whose value comes mainly from it, such as hosting it for a fee. You also may not use it to make a dataset for training AI, without written permission. Running Glint and connecting AI apps to it, as this README describes, is allowed.
