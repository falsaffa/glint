# Glint

AI-first analytics for small and medium businesses.

## Host it yourself

You need only Docker. Glint comes with its own database and image storage, or runs alone with yours. [Host Glint yourself](self-host/README.md) has the steps for both, and for backing up and upgrading.

## Develop it

You need Go, Node, and Docker.

```sh
make install
make dev
```

The first time, `make dev` prints a setup link. Open it, enter your name and email, and create a passkey: that makes you the local Glint's Admin.

If your local Glint was set up with PocketID, which it no longer uses, run `make sign-in-link email=you@example.com` and open the link to add a passkey.

The first `make dev` also makes an encryption key, which protects the passwords of the databases you connect, and says where it's kept. Every clone of Glint on your computer uses it. If you delete it, you have to enter those passwords again.

If your local Glint got its secrets from 1Password, [move it](docs/specs/20261228080621-run-without-1password.md#moving-an-existing-local-glint) before you run `make dev`.

## Sign in with an identity provider

People sign in with passkeys, which Glint keeps itself. Glint never stores passwords. To let them sign in with your own identity provider too, such as Okta, Microsoft Entra, Keycloak, or PocketID, an Admin adds it in **Settings › Sign-in**, with no restart:

1. Choose its name, which its buttons show, such as `Acme SSO`. The dialog shows the callback that name gives, such as `https://glint.example.com/auth/oidc/acme-sso/callback`.
2. Register Glint at the provider as a web app (a confidential client) with that callback, and the scopes `openid profile email`.
3. Enter the provider's issuer address, and the client ID and secret it gave Glint. Glint checks it can read the provider before saving, and keeps the secret encrypted.

A Glint can have several. People still join by invitation, unless a provider adds them through SCIM, below.

A Glint that used `GLINT_POCKETID_*` settings won't start until they're removed. Add the same PocketID in Settings › Sign-in, as the first provider, and its people go on signing in as before.

### Deactivate people when they leave, with SCIM

With SCIM, the identity provider deactivates people in Glint when it takes Glint away from them, or when they leave, and Glint signs them out at once. In Settings › Sign-in, choose **Set up SCIM…** in the provider's menu. Glint shows its SCIM address, such as `https://glint.example.com/scim/v2`, and a token, once. In the provider, turn on SCIM provisioning for Glint with them:

- **Okta:** in Glint's app, choose SCIM 2.0, with `userName` as the unique identifier for users, and turn on Create Users, Update User Attributes, and Deactivate Users.
- **Microsoft Entra:** in Glint's enterprise app, set Provisioning to Automatic, with the address as the Tenant URL and the token as the Secret Token.

The provider manages the people it assigns Glint to who have a Glint account, matched by email, and Settings › Users marks them. By default, new people still need an invitation. To let the provider add them, tick **Add the people it assigns Glint to**, and choose whether they're Viewers or Editors. They sign in with the provider, with no invitation, as long as it says who they are in a way Glint can trust: `externalId` is their subject there, as with Okta, or their email is verified. Microsoft Entra does neither by default, so give the people it adds a sign-in link from Settings › Users the first time, and they link Entra on their Account page. If the provider reactivates someone, Glint reactivates them only if SCIM was what deactivated them. SCIM never deactivates the last active Admin.

## Set up email

Glint emails invitations, and links to add a way to sign in, through your own mail server or email service. An Admin sets it up in **Settings › Email**, with no restart. Until then, Admins copy those links and send them another way.

Saving sends the Admin a test email, and nothing is saved if the mail server refuses it. The password is kept encrypted, and never shown again.

| Email account | What to enter |
|---|---|
| An email service, such as Amazon SES, Postmark, or Resend | The SMTP server, username, and password it gives you, and a From address you've verified there |
| Gmail or Google Workspace | `smtp.gmail.com`, STARTTLS, port 587, your address as the username, and an [app password](https://support.google.com/accounts/answer/185833), which needs 2-Step Verification |
| Google Workspace's [SMTP relay](https://knowledge.workspace.google.com/admin/gmail/advanced/route-outgoing-smtp-relay-messages-through-google) | `smtp-relay.gmail.com`, STARTTLS, and port 587. A Workspace admin turns it on first. Leave the username empty if it lets Glint in by its IP address |
| Your own mail server | Its name, which must match its certificate. If the certificate is from your own authority, the machine Glint runs on has to trust it |

Mailboxes on Microsoft 365 aren't supported, since Microsoft is [turning off passwords for SMTP](https://techcommunity.microsoft.com/blog/exchange/reminder-smtp-auth-basic-authentication-will-be-disabled-by-default-soon/4583078). Use an email service instead.

A Glint with `GLINT_EMAIL`, `GLINT_EMAIL_PASSWORD`, or `GLINT_EMAIL_FROM` set won't start until they're removed. `GLINT_EMAIL=log`, which writes emails to the log instead, is only for development.

## Behind a proxy

Admins can see who did what in **Settings › Audit log**, with the IP address it came from. If Glint is behind a proxy or load balancer, set `GLINT_TRUSTED_PROXIES` to its addresses or ranges, separated by commas, such as `10.0.0.0/8`. Glint then takes the address from the proxy's `X-Forwarded-For`. Without it, every entry has the proxy's own address.

## Connect an AI app

Glint is the authorization server for its own MCP server, so nothing needs registering. Turn on AI apps in **Settings › AI**. Then, in Claude Code:

```sh
claude mcp add --transport http --client-id glint-mcp glint http://localhost:1230/mcp
```

Or open **Connect AI apps (MCP)** in Glint's account menu, which has the steps for each app and lets you choose what it may do.

Run `/mcp` in Claude Code to connect. Glint opens and asks what to allow, and **Connected apps** on your Account page disconnects it. Other apps on your computer need the same address and client ID.

Ask for a chart, and apps that can show one, such as Claude, ChatGPT, and Cursor, show Glint's own in the conversation. Claude Code can't yet, so it gives a link that opens the chart in Glint. `make dev` gives only links too.

For a Glint that is deployed:

1. Apps connect to `/mcp` at Glint's own address, such as `https://glint.example.com/mcp`, so there's nothing to set. To keep them on an address of their own instead, send it to port 1230 and set `GLINT_MCP_URL` to it, without a path. Apps in the cloud, such as claude.ai and ChatGPT, need HTTPS.
2. Claude, ChatGPT, and VS Code then need only the address, without a client ID, since they identify themselves with a metadata document. To let other such apps ask for access, set `GLINT_MCP_APPS` to the addresses of their documents, separated by commas. It starts as `https://claude.ai/oauth/*, https://chatgpt.com/oauth/*, https://vscode.dev/oauth/*`.

See [CLAUDE.md](CLAUDE.md) for the other commands and [docs/](docs/) for what we're building.

## License

Glint is source-available under the [Apache NON-AI License, Version 2.0](LICENSE), with the [Commons Clause](https://commonsclause.com/). You may use, change, and share it at no cost. You may not sell it, or a service whose value comes mainly from it, such as hosting it for a fee. You also may not use it to make a dataset for training AI, without written permission. Running Glint and connecting AI apps to it, as this README describes, is allowed.
