# Identity providers in settings

Status: Built, except trying Okta and Microsoft Entra by hand

## Goal

After [Sign in without PocketID](20261223144432-sign-in-without-pocketid.md), Glint's identity provider comes from `GLINT_OIDC_*` settings on its server. Changing it means editing the server's environment and restarting Glint, which an Admin often can't do.

After this change:

- **Admins add identity providers in Settings › Sign-in,** with no restart. A Glint can have several, such as the company's Okta and, later, Google.
- **Glint follows the identity provider through SCIM.** When the provider removes someone, or takes Glint away from them, Glint deactivates them at once: their sessions and AI apps stop working. If an Admin allows it for that provider, Glint also makes accounts for the people the provider assigns Glint to, so they can sign in without an invitation.

Passkeys, invitations, setup links, and sign-in links stay as they are.

## Words

- **Identity provider:** an OpenID Connect provider an Admin added, such as Okta, Microsoft Entra, Keycloak, or PocketID.
- **SCIM:** the standard way an identity provider tells apps who joined, changed, and left ([RFC 7644](https://www.rfc-editor.org/rfc/rfc7644)). The provider calls Glint; Glint never calls the provider.
- **Provisioned:** an account the identity provider made through SCIM, rather than through an invitation.

## Requirements

### Settings › Sign-in

- A new Settings tab, **Sign-in**, for Admins. It lists the identity providers: name, issuer, whether it's on, how many people sign in with it, and whether SCIM is on.
- **Add an identity provider** asks for:
  - a name, shown on the buttons, such as "Sign in with Acme SSO"
  - the issuer, such as `https://acme.okta.com`
  - a client ID and client secret
- As the Admin types the name, the dialog shows the callback to register at the provider, such as `https://glint.example.com/auth/oidc/acme-sso/callback`. The part from the name is fixed once the provider is added, so renaming it later doesn't break the callback.
- Before saving, Glint reads the provider's discovery document. If it can't, or the issuer in it differs, nothing is saved, and the dialog says why. The provider may be on the company's own network, since Admins choose it.
- The client secret is encrypted with `GLINT_ENCRYPTION_KEY`, as connection passwords are, and is never shown again. Editing a provider leaves the secret as it is unless a new one is typed.
- **Turning a provider off** removes its button and refuses sign-ins with it. People keep their identities there for when it's turned back on.
- **Removing a provider** deletes the identities at it. The confirmation says how many people sign in only with it, who then need a sign-in link. Admins can't remove the provider that is their own only way in.
- People who signed in with PocketID before [Sign in without PocketID](20261223144432-sign-in-without-pocketid.md), whose identities still name `pocketid`, are adopted by the first provider added. With the same PocketID, they go on signing in as before.

### Signing in

- The sign-in page, the setup page, the invitation page, and the Account page offer every provider that's on, in the order they were added.
- Each provider has its own `/auth/oidc/{id}/login` and `/auth/oidc/{id}/callback`. Each provider has its own callback, so a code from one can never be redeemed at another.
- Changes apply to the next sign-in, with no restart.

### SCIM

- Each provider's row has **Set up SCIM**, which shows:
  - the SCIM address, `{GLINT_BASE_URL}/scim/v2`
  - a token, shown once, which the Admin pastes into the provider
  - **Add the people it assigns Glint to**, off by default, and the role they get: Viewer, the default, or Editor. Admins are made only by Admins. Some companies assign apps to everyone, and don't want all of them in Glint.
- **Who SCIM adds** changes that choice later, without a new token.
- The token is random, stored only as a hash, and identifies the provider. **Make a new token** replaces it at once. **Turn off SCIM** deletes it.
- Glint offers SCIM 2.0's `Users`, with the requests Okta and Microsoft Entra make:
  - list them, filtered by `userName` or `externalId`
  - get one, add one, replace one, and change one with `PATCH`
  - delete one
  - Glint also serves `ServiceProviderConfig`, `ResourceTypes`, and `Schemas`.
- A SCIM user is a Glint account. Its `id` is the account's ID, its `userName` and email are the account's email, and its name is the account's name.
- A provider sees and changes only the people it added, and the people it linked by email. Linking happens when it adds someone who already has an account. Everyone else is invisible to it.
- **Adding someone:**
  - If an account has their email, Glint links it to the provider and changes nothing else. Their role and groups stay as an Admin set them. This happens whether or not the provider may add people.
  - If no account has their email and the provider may add people, Glint makes one with the provider's role, in Everyone. They join no other groups.
  - If no account has their email and the provider may not add people, Glint makes nothing. The provider gets an error saying to invite them in Glint, or to let the provider add people in Settings › Sign-in.
  - On their first sign-in with that provider, Glint matches them by the provider's subject when `externalId` is it. Otherwise it matches by email, but only when the provider says the email is verified (`email_verified`). It matches only accounts the provider made, not ones it linked.
  - A provider that sends neither, as Microsoft Entra doesn't by default, can't be matched. An Admin gives such a person a sign-in link from Settings › Users, and they link the provider on their Account page.
- **Deactivating:** `active: false`, or deleting them, deactivates the account. Their sessions end and their AI apps stop at once, as when an Admin deactivates someone. Glint never deletes an account, so what they made stays where it is.
- **Reactivating:** `active: true` reactivates someone only if SCIM deactivated them. Someone an Admin deactivated stays deactivated.
- **Changes:** a new name or email from the provider replaces the account's.
- SCIM can't deactivate the last active Admin, just as an Admin can't. The provider gets an error, and Settings › Sign-in shows it until SCIM next changes someone.
- Settings › Users marks provisioned people and people linked to SCIM, so an Admin knows the provider manages them. An Admin can still change their role and groups.
- SCIM only goes one way. Deactivating someone in Glint doesn't tell the provider.

### Settings that are retired

- `GLINT_OIDC_*` was never released, so it goes without a migration. Glint refuses to start while any `GLINT_OIDC_*` or `GLINT_POCKETID_*` setting is set, and says to add the provider in Settings › Sign-in.

## Design

### Glint database

| Table | Holds |
|---|---|
| `identity_providers` | ID from the name, name, issuer, client ID, the encrypted client secret, whether it's on, the SCIM token's hash and role, who added it, and when |
| `scim_links` | Provider, account, the provider's `externalId`, whether the provider made the account, and whether SCIM deactivated it |

- `identities.issuer` stays the issuer URL, so a person stays the same person if a provider is removed and added again.
- Both tables are in [search](013-search.md)'s list of tables it leaves out, with the reason "not something people open".

### API

- `IdentityProviderService`, for Admins only: list, add, change, turn off, and remove providers, and set up, renew, and turn off SCIM. It never returns a client secret, or a SCIM token except once when it's made. It changes who has access, so it's hidden from AI apps, as all of Settings is.
- `/auth/providers` lists the providers that are on.
- `/scim/v2/` is on the API port, with the website's address routing it there, as `/apps/token` is. It needs a provider's SCIM token instead of a session, like `/apps/token`. It answers in SCIM's JSON and errors, and never logs the token.

### Backend

- `internal/auth` reads providers from the database on each sign-in, with each provider's discovery document cached until the provider changes.
- `internal/scim` (new) is the SCIM server. It changes accounts only through the settings store, so its deactivating is the same as an Admin's, with the last-Admin rule.

### Tests

- The end-to-end tests add the stand-in provider through Settings › Sign-in, instead of with `GLINT_OIDC_*`.
- Go tests replay the requests Okta and Entra make, as their documentation shows them.

## Acceptance Criteria

- [x] An Admin adds an identity provider in Settings › Sign-in, and people sign in with it, with no restart.
- [x] A provider Glint can't read, or whose issuer differs, isn't saved.
- [x] No API returns a client secret, or a SCIM token after it's made.
- [x] Turning a provider off refuses sign-ins with it at once. Removing one is refused when it's the Admin's own only way in.
- [x] A code from one provider can't be redeemed at another.
- [x] Glint refuses to start while a `GLINT_OIDC_*` or `GLINT_POCKETID_*` setting is set.
- [x] Deprovisioning someone at the provider deactivates them in Glint: their sessions and AI apps stop at once.
- [x] Reactivating at the provider undoes only SCIM's deactivation, never an Admin's.
- [x] A provider that may add people adds someone new, who signs in with it with the provider's role and no invitation. One that may not adds no one.
- [x] A provider can't see or change people it didn't add or link, and can't deactivate the last Admin.
- [ ] Okta and Microsoft Entra provision and deprovision a test user. (Run by hand, with their free developer accounts.)
- [x] Its main journeys have end-to-end tests: adding a provider and signing in with it, and SCIM deactivating someone.

## Build Order

Each step is a branch of its own, on top of `signin-4-oidc`, and `make check` passes after each.

1. **Providers in Settings.** `identity_providers`, Settings › Sign-in, providers read from the database, the per-provider callback, and `GLINT_OIDC_*` retired.
2. **SCIM deprovisioning.** `scim_links`, the SCIM token, `/scim/v2/Users`, linking by email, and deactivating and reactivating.
3. **SCIM provisioning.** The per-provider choice to add people, adding them with the provider's role, and matching them on their first sign-in.

## Not in this pass

- SCIM `Groups`, which would let the provider choose people's Glint groups.
- Telling the provider when Glint deactivates someone.
- Glint asking the provider who left, for providers without SCIM.
- Google, which comes next as an identity provider an Admin adds, with Google's issuer filled in.

## Decisions to Confirm

1. **Several providers, not one.** Settings makes it no harder than one, and Google is next. Each gets its own callback.
2. **`GLINT_OIDC_*` is retired, with no fallback.** It was never released, so no Glint has it set.
3. **SCIM adds people only if an Admin allows it for that provider** (step 3), off by default. Then assigning Glint at the provider is a way in, beside invitations, with a role the Admin chose for that provider. Otherwise a provider only links and deactivates people, and new people still need invitations. (Confirmed.)
4. **SCIM can't deactivate the last Admin.** Otherwise a provider could lock everyone out. The cost is that a departed last Admin stays active until another Admin is made.
5. **Matching a provisioned person on their first sign-in** uses the provider's subject, or else its verified email. Without that check, someone who could change their own email at the provider could take another person's account.
