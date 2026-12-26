# Sign in without PocketID

Status: Built: all four steps. A real PocketID as the identity provider is still to be tried by hand. [Identity providers in settings](20261223164724-identity-providers-in-settings.md) replaced the `GLINT_OIDC_*` settings with Settings › Sign-in.

## Goal

Glint needs PocketID today: people sign in with it, Glint creates invited people's accounts through its admin API, and it gives AI apps their access tokens. Every customer has to run PocketID next to Glint, even one that already has an identity provider it would rather use.

After this change, Glint needs nothing beside it to sign people in:

- **Passkeys are built in.** Anyone can sign in to Glint with a passkey that Glint itself registers and checks. Glint never stores a password, and never offers one.
- **A customer's own identity provider is optional,** through standard OpenID Connect. Any compliant provider works, PocketID included, for a customer that runs its own. When one is set up, people choose it or a passkey.
- **Glint gives AI apps their access itself,** so MCP works the same with or without an identity provider.

Google sign-in comes next, in a spec of its own. It builds on the OpenID Connect support from this one.

## Words

- **Identity provider:** the customer's own OpenID Connect provider, such as Okta, Microsoft Entra, Keycloak, or a PocketID they run. Glint has at most one.
- **Way in:** a passkey, or an identity at the identity provider. Everyone has at least one, and can have several.
- **Setup link:** a one-time link that creates the first Admin on a new Glint.
- **Sign-in link:** a one-time link that lets someone who already has an account add a way in, for example after losing their passkey.

## Requirements

### Setting up a new Glint

On a new Glint, with no users yet, the first Admin has to prove they're the one who installed it. Whoever reaches the address first can't claim it, even on a public address, and even when the identity provider lets anyone sign in, as Google does.

- Opening a new Glint shows **Glint isn't set up yet**: "Whoever installed Glint can run `glint setup-link` on its server to get the link that sets it up."
- `glint setup-link` prints a setup link, `/setup/<code>`. The code is random, stored only as a hash, works once, and lasts an hour. Running the command again replaces the old link. It refuses once Glint has a user.
- The setup link isn't written to Glint's log, since logs are often sent elsewhere. Glint logs only that it isn't set up yet, and which command to run.
- The setup page asks for a name and an email, then offers **Create a passkey** and, if there's an identity provider, **Continue with {provider}**. Either way makes the first Admin, signed in, and uses up the link.
- In development, `make dev` runs `glint setup-link` once the backend is up and Glint has no users, so the link is in the terminal.

### Signing in

- The sign-in page has **Sign in with a passkey** and, if there's an identity provider, **Sign in with {provider}**.
- Passkeys are discoverable, so there's no email to type: the browser offers the passkeys it has for this Glint. Signing in requires user verification, such as a fingerprint, a face, or the device's PIN.
- The sign-in page explains a refusal as now, for someone not invited or deactivated. An invitation no longer names who it's for at the provider, so Glint can't tell that someone signing in without its link is invited. The not-invited message says to open the invitation's link, if they have one.
- A session is what it is today: an opaque token in a cookie that lasts 7 days, stored only as a hash.
- Over HTTPS, Glint's cookies have names that start with `__Host-`, so browsers take them only from Glint's own address, and Glint tells browsers to use only HTTPS for it. No other address, such as another subdomain, can give a browser one of Glint's cookies.
- A sign-in with the identity provider that's under way is kept in Glint, for 30 minutes at most, and works once. The browser's cookie only names it, so nothing in a cookie can change what the sign-in is for.

### Joining by invitation

An admin invites someone as they do today, with a name, an email, a role, and groups. Glint no longer sets up an account anywhere else first.

- The invitation's link, `/invite/<token>`, opens a page in Glint: **Join Glint**, with who invited them, and the name, email, and role it's for.
- It offers **Create a passkey** and, if there's an identity provider, **Continue with {provider}**. Either way makes their account with the invitation's role and groups, signs them in, and uses up the invitation.
- **The link is the proof.** It's random, stored only as a hash, works once, lasts 7 days, and is sent to their email, or passed on by the admin. A passkey has nothing else to check. With the identity provider, the email it gives doesn't have to match the invitation's, since people often have an alias or a second address there.
- With a passkey, the account takes the invitation's name and email. With the identity provider, it takes the provider's, and the invitation's when the provider doesn't give one, as now.
- An expired, used, or replaced link explains itself, as now.
- Someone who signs in with the identity provider without an account or a link is refused, with the email they signed in as, as now. Anyone at the provider can try, so it can't make accounts on its own.

### Ways in

Everyone manages their own ways in on a new **Account** page, opened from the account menu.

- **Passkeys:** each one is listed with the name the browser or Glint gave it, such as "iCloud Keychain" or "Passkey 2", when it was added, and when it was last used. People can add one, rename one, and remove one.
- **{Provider} account:** with an identity provider, it shows the email linked to it, or **Link your {provider} account**, which goes through the provider and adds that identity as a way in. Unlinking removes it.
- Removing the last way in is refused, so no one can lock themselves out.
- Adding a way in while signed in needs no sign-in link: the session is enough.
- Only the person themselves can start linking, from this page. Glint remembers who began it, and links nothing unless the same person's browser comes back from the provider. An address that another site sends them to links nothing.

### Losing a passkey

- In Settings › Users, an admin can choose **Make a sign-in link** for someone. It works once, lasts 24 hours, and lets them add a passkey or link their identity provider account. Their other ways in keep working.
- Glint emails it to them, if email is set up, and shows it to the admin to copy. It also emails them that a link was made, and by whom, so a link made without them asking doesn't go unseen.
- For a Glint whose admins have all lost their passkeys, `glint sign-in-link <email>` on its server prints a sign-in link for an Admin. It refuses anyone else, who can ask an Admin.
- Users shows each person's ways in, such as "2 passkeys" or "Acme SSO".

### Leaving

- Deactivating someone ends their sessions and their AI apps' access at once. Their ways in stay, so reactivating them is all it takes to let them back in.
- An admin can't remove someone's passkeys. Deactivating them is how to keep them out.

### AI apps

Glint becomes the OAuth 2.1 authorization server for its own MCP server. Until now [MCP](010-mcp.md) relied on PocketID for this, and most identity providers can't do it: they don't issue tokens for other people's APIs.

- Glint's MCP server says that Glint is its authorization server (RFC 9728), and Glint publishes its authorization server metadata (RFC 8414).
- **Approving an app happens in Glint.** The app sends the person to `/apps/authorize`, which asks them to sign in if they aren't already. It shows the app's name and address, and what it asks for: **Read your charts, dashboards, and data** always, and **Make changes** as a box they can untick. **Allow** sends them back to the app, and **Don't allow** refuses it.
- **Apps identify themselves** as they do now: with a client ID metadata document, as Claude, ChatGPT, and VS Code do, or with the client ID `glint-mcp`, which accepts only `localhost` and Cursor as destinations. Glint fetches metadata documents only over HTTPS, only from addresses on its allowlist, and never from a private network address. The allowlist starts as the one in `compose.yaml` today, and `GLINT_MCP_APPS` replaces it.
- Codes need PKCE and last a minute. Access tokens are opaque, stored only as hashes, last an hour, and work only for Glint's MCP server. Refresh tokens last 30 days and change each time they're used.
- Glint checks the person on every request, so the rule that they must have signed in on the website in the last 30 days goes away.
- **Connected apps** on the Account page lists each app with what it may do and when it was last used. **Disconnect** ends its access at once, with no hour left on its token.
- Settings › AI turning AI apps off still refuses everything, as now. The connect dialog in the account menu no longer mentions PocketID.

### The identity provider

- It's set with `GLINT_OIDC_ISSUER`, `GLINT_OIDC_CLIENT_ID`, `GLINT_OIDC_CLIENT_SECRET`, and `GLINT_OIDC_NAME`, which is the provider's name on its buttons, such as "Acme SSO". The first three are all needed, or none. Without them, Glint offers only passkeys.
- Glint is registered with it as a confidential client, with the callback `{GLINT_BASE_URL}/auth/oidc/callback`, and asks for `openid profile email`. Signing in uses the authorization code flow with PKCE, a state, and a nonce, as now.
- An identity is its issuer and subject, so a person stays the same person whatever their email becomes.
- Glint discovers the provider on first use, so it starts while the provider is down, as now.

### Passkeys and Glint's address

- A passkey belongs to Glint's host name, from `GLINT_BASE_URL`. Moving Glint to another host name means everyone adds a passkey again, through sign-in links. People who use the identity provider aren't affected. Changing only the port doesn't matter.
- Browsers allow passkeys only over HTTPS, or on `localhost`. Glint refuses to start with an `http` address on any other host.

### Existing Glints

- People keep their accounts, roles, groups, folders, and everything they made.
- An existing person's PocketID identity becomes an identity at the identity provider. If `GLINT_OIDC_ISSUER` is set to that same PocketID, they go on signing in with it as before.
- If not, an Admin runs `glint sign-in-link <email>` to add a passkey, then makes sign-in links for everyone else from Settings › Users.
- The `GLINT_POCKETID_*` settings are gone. Glint refuses to start while any is still set, and says which settings replace them.

## Design

### Glint database

New tables, through new migrations. Merged ones aren't edited.

| Table | Holds |
|---|---|
| `passkeys` | User, credential ID, public key, sign count, transports, name, when it was added and last used |
| `identities` | User, issuer, and subject, unique on issuer and subject, and when it was last used |
| `passkey_challenges` | Each challenge Glint sent for a passkey ceremony, for what, and its expiry. It's used once and deleted, so an old answer can't be replayed |
| `sign_in_links` | A setup or sign-in link's hash, who it's for, who made it, its expiry, and when it was used |
| `sign_in_attempts` | A sign-in with the identity provider that's under way: what it's for, who began linking, and its expiry |
| `app_clients` | Each AI app Glint has seen: its client ID, name, and destinations, from its metadata document |
| `app_grants` | Each connection: who approved which app for what, and when it was last used |
| `app_tokens` | The hashes of codes, access tokens, and refresh tokens, and what each is for and until when |

- `users.provider` and `users.subject` move into `identities`, and are then dropped. On startup until then, Glint gives the rows still named `pocketid` the issuer of the PocketID it was set up with, so the migration knows which issuer they belong to.
- `invitations.provider`, `invitations.subject`, and `invitations.subject_created` are dropped. An invitation is only its link, its person, and what they'll get.
- Each new table is in [search](013-search.md)'s list of tables it leaves out, with the reason "not something people open".

### Server

- `internal/auth` keeps signing in. Passkeys use [go-webauthn](https://github.com/go-webauthn/webauthn), not code of Glint's own, since checking them is easy to get subtly wrong. The relying party is Glint's host name.
- The passkey and sign-in endpoints work without a session, so they're plain HTTP endpoints under `/auth/`, as today, and not API methods. They get the same cross-origin protection as the API.
- A new package, `internal/appauth`, is the authorization server for AI apps. `internal/mcpserver` checks tokens through it, rather than through the identity provider.
- `internal/pocketid` is removed, and so is everything in `settings` that called it.
- `glint setup-link` and `glint sign-in-link` are commands of the `glint` binary, which reads the same settings as the server. In Docker, they run with `docker exec`.

### API (ConnectRPC)

- `AccountService`: list, rename, and remove your passkeys, and unlink your identity provider account. Adding a passkey or a link goes through `/auth/`, since the browser and the provider take part.
- `AppService` gains approving an app's request, for the page at `/apps/authorize`, and listing and disconnecting your apps. Apps get their tokens from `/apps/token`, which isn't an API method, since apps call it without a session.
- `SettingsService` gains making a sign-in link, and Users gains each person's ways in.
- Every new method is hidden from AI apps: they change who can sign in, or who has access.

### Website

- The sign-in, setup, and invitation pages, and the Account page, use Mantine components only.
- The browser's own `navigator.credentials` makes and uses passkeys, with a few lines to convert their binary fields. No library is added.
- Nothing loads from another address, so the Content-Security-Policy stays as it is.

### Development and tests

- `compose.yaml` loses PocketID, `dev.env` loses its settings, and `make secrets` no longer registers anything. The README says to open the setup link that `make dev` prints.
- `make sign-in-link email=…` runs `glint sign-in-link` with `dev.env`, which is how a local Glint set up with PocketID gets its Admin back.
- The end-to-end tests' stand-in for PocketID becomes a stand-in for any identity provider, without PocketID's admin API.
- Passkeys are tested in a real browser with Chromium's virtual authenticator, so no test needs a person.

## Acceptance Criteria

- [x] A new Glint can't be set up without the setup link, and `glint setup-link` refuses once it has a user.
- [x] The setup link makes the first Admin with a passkey, or with the identity provider.
- [x] Someone signs in with a passkey, with no email to type, and with the identity provider when one is set up.
- [x] An invited person joins with a passkey, or with the identity provider, and gets the invitation's role and groups.
- [x] A used, expired, or replaced invitation link, setup link, or sign-in link doesn't work.
- [x] Someone at the identity provider without an account or an invitation is refused.
- [x] A replayed passkey answer, one for another host, and one without user verification are refused.
- [x] People add, rename, and remove passkeys, and link and unlink the identity provider, but can't remove their last way in.
- [x] Linking that someone else began, or that another site started, links nothing.
- [x] A sign-in link from an admin, or from `glint sign-in-link`, lets someone add a way in, and tells them by email that it was made.
- [x] Deactivating someone ends their sessions and their apps' access at once.
- [x] The official MCP client discovers Glint, is approved in Glint, and makes, updates, and runs a chart, with no PocketID running.
- [x] Unticking Make changes takes those tools away, and Disconnect ends an app's access at once.
- [x] Glint fetches no metadata document from an address that isn't on its allowlist, or is on a private network.
- [ ] A real PocketID, set up as the identity provider, signs people in, and an existing Glint's PocketID users go on signing in with it. (Run by hand.)
- [x] Glint starts and works with no PocketID, and no `GLINT_POCKETID_*` setting.
- [x] Its main journeys have end-to-end tests: setting up, signing in with a passkey, joining with a passkey and with the identity provider, and approving an AI app.

## Build Order

Each step is a branch of its own, and `make check` passes after each. PocketID keeps working until the last.

1. **Passkeys.** The new tables for passkeys, identities, and links. The setup link and `glint setup-link`, signing in with a passkey, the Account page's passkeys, and sign-in links. PocketID still works beside them.
2. **Invitations without PocketID's admin API.** Joining with a passkey or with the provider, the invitation page, and removing `internal/pocketid`.
3. **Glint authorizes AI apps.** `internal/appauth`, the approval page, Connected apps, and MCP checking Glint's own tokens.
4. **Any identity provider.** `GLINT_OIDC_*` replaces `GLINT_POCKETID_*`, PocketID leaves `compose.yaml`, the scripts, and the tests, and the old columns are dropped. The docs that mention PocketID are updated: `CLAUDE.md`, the README, [Technical requirements](../technical-requirements.md), [Access control](009-access-control.md), and [MCP](010-mcp.md).

## Not in this pass

- Google sign-in, which comes next.
- More than one identity provider at a time.
- Requiring the identity provider, with passkeys turned off for everyone else.
- Roles or groups from the identity provider, and SCIM.
- Dynamic client registration for AI apps. Apps without a metadata document use `glint-mcp`, or wait.
- Passwords, and codes sent by email, which Glint never offers.

## Decisions to Confirm

1. **A setup link, not the first visitor.** The first Admin needs the link from `glint setup-link`, rather than the first person to open Glint saying it's them. On a public address, or with a provider anyone can sign in to, the first visitor could be anyone. The link isn't logged, so it can't leak through logs.
2. **Glint becomes the authorization server for AI apps.** This reverses [MCP](010-mcp.md)'s decision to leave that to PocketID. Without it, AI apps would work only with a provider that issues tokens for Glint, and never with passkeys alone. It's the most security code in this spec, so it's a step of its own.
3. **An invitation's link is the proof, for both ways in.** Glint doesn't require the identity provider's email to match the invitation's. A passkey has nothing to match, and requiring it for the provider would trip up people with aliases.
4. **An admin can make a sign-in link for anyone,** to recover a lost passkey. An admin could use it to become that person, so Glint emails the person each time one is made.
5. **Existing PocketID users carry over** when the same PocketID is set as the identity provider, and otherwise come back through sign-in links.
