# 009: Access Control

Status: Draft, with the decisions below

## Goal

Today every signed-in user can see and change everything except other people's My Folders, and anyone can add a database connection. This spec gives Glint:

1. **Roles.** Each user is an **Admin**, an **Editor**, or a **Viewer**. A role is the most a user can ever do.
2. **Folder permissions.** Folders grant **Viewer**, **Editor**, or **Admin** to users and groups. Charts and dashboards have no permissions of their own; they take their folder's.
3. **Groups** of users, which folders and connections grant access to.
4. **Connection permissions.** A user or group can write queries on a connection, or not.
5. **Settings,** for admins: users, groups, connections, and Glint's own settings.

Spec 004 left room for this: every folder, chart, and dashboard method already checks access through `folders.CanAccess`.

## Scope

1. Roles, the first admin, invitations, and Settings with Users. Connections and Status move into Settings.
2. Groups, and the Everyone group.
3. Folder permissions: granting them, checking them everywhere, and Browse showing only what a user can see.
4. What each role can do, enforced on the server and reflected on the pages.
5. Connection permissions.
6. Admins' way to reach all content.

### Not in this pass

- Fine-grained connection rules, such as which tables or rows a user may query. Connection access is all or nothing for now, but stored so finer rules can join it.
- Permissions on a single chart or dashboard, separate from its folder. [Sharing a Chart or Dashboard](20261223074312-chart-and-dashboard-sharing.md) adds them.
- Roles or groups taken from PocketID's own groups.
- An audit log of who changed what. [Audit log](20261225123243-audit-log.md) adds it.

## Words

- A user's **role** is set by an admin: **Admin**, **Editor**, or **Viewer**.
- A **grant** gives a user or a group a **level** on a folder or a connection.
- **Folder levels**, from least to most: **Viewer**, **Editor**, **Admin**.
- A user's **access** to a folder is the level they actually have there, after everything below is applied.
- The **top level** is where the organization's top folders live. It isn't a folder, and has no grants.

## Roles

| | Viewer | Editor | Admin |
|---|---|---|---|
| See folders, charts, and dashboards they have access to | ✓ | ✓ | ✓ |
| Change filter values on, and refresh, what they can see | ✓ | ✓ | ✓ |
| See the SQL of charts they can see | | ✓ | ✓ |
| Create, change, move, and delete content where their access allows | | ✓ | ✓ |
| Write queries, on connections they're granted | | ✓ | ✓, every connection |
| Settings: users, groups, connections, Glint's settings | | | ✓ |
| Reach all content through Settings › Content | | | ✓ |

- A role is a ceiling. A Viewer granted Editor on a folder can still only view it. A user's access is the lower of their role and what folders grant them.
- Editor and Admin roles can hold any folder level, including folder Admin. The Admin role isn't needed to manage a folder's permissions.
- In Browse, and everywhere outside Settings, an Admin is like any other user: they see what's granted to them. Settings › Content is their way to everything else.
- **The first admin.** On a new Glint, with no users yet, the first person to sign in becomes an Admin. ([Sign in without PocketID](20261223144432-sign-in-without-pocketid.md): now the person with the setup link from `glint setup-link`.) After that, Glint is invitation only.
- **At least one Admin.** The last Admin can't be demoted or deactivated.
- **Deactivating** a user signs them out everywhere and refuses their next sign-in. Their content stays where it is. Their My Folder is kept and can be reached through Settings › Content.

## Invitations

> [Sign in without PocketID](20261223144432-sign-in-without-pocketid.md) changed how people join. An invitation's link opens a **Join Glint** page in Glint, where they create a passkey or continue with the identity provider, and the link alone is the proof. Glint no longer sets up an account at PocketID, so the struck-out parts below are gone.

- An admin invites someone in Settings › Users with their name, email, role, and optionally the groups they join.
- ~~Glint sets up their PocketID account itself, through PocketID's admin API, so admins never have to visit PocketID:~~
  - ~~If PocketID has no user with that email, Glint creates one. If it has one, which happens when the customer's PocketID serves other apps too, Glint uses it.~~
  - ~~The invitation remembers that PocketID user's ID, so signing in later matches on PocketID's ID, not on an email someone could change.~~
- Glint emails the person an invitation with a link to Glint, such as `/invite/<token>`. The token is random, stored only as a hash, and lasts 7 days.
- ~~Opening the link:~~
  - ~~For a PocketID user that Glint created, Glint asks PocketID for a one-time login code, which lasts 15 minutes, and sends the person to PocketID's `/lc/<code>?redirect=…`, where the redirect is PocketID's own sign-in for Glint. They add a passkey there and land in Glint signed in. Step 1 checks in a real browser that PocketID keeps the redirect through adding a passkey; if it doesn't, they open the link again, which then goes straight to signing in.~~
  - ~~For a PocketID user that already existed, the link goes straight to signing in with their existing passkey.~~
- On their first sign-in, Glint makes their account with the invitation's role and groups, and uses up the invitation. ~~This needs both the link and the PocketID user it's for:~~
  - ~~Without the link, someone who changed their PocketID email to an address about to be invited could take the invitation. PocketID lets people change their own email without checking it, unless its admin turns that off.~~
  - ~~With the link but signed in as someone else, they're refused as not invited, since a link can be passed on.~~
  - ~~Someone who is invited but signs in without the link is told to open it. That includes someone who added their passkey but didn't get back to Glint.~~
- Someone who signs in without an invitation is refused, with a page that shows the email they signed in with, so they can ask an admin.
- Users lists invitations not yet used. An admin can change, resend, or revoke them, and **Copy link** gives a link so it can be sent another way.
  - Resending makes a new link and the old one stops working.
  - Because only the token's hash is stored, Glint can't show a link again. **Copy link** makes a new one, like Resend without the email, and says first that the old link will stop working.
  - ~~Revoking deletes the PocketID user too, if Glint created it and it has never signed in.~~
- People who already use Glint keep their accounts; they don't need an invitation.
- Deactivating someone in Glint leaves their account at the identity provider alone, since other apps may use it.

### Email

> [Email](20261226125459-email.md) moved this to Settings › Email, where an Admin sets up the mail server. `GLINT_EMAIL` can now only be `log`, for development.

- `GLINT_EMAIL` says how Glint sends email:
  - ~~An `smtp://` or `smtps://` URL, with the password from 1Password, sends real email.~~
  - `log` writes each email, link included, to Glint's terminal output instead. `dev.env` sets `log`, so invitations in development show up in the `make dev` output.
  - Unset, Glint sends no email, and admins use **Copy link**. Settings › Users says email isn't set up.
- Email is plain text and HTML from Glint's own templates. Names in it are escaped, never inserted as HTML.
- ~~Glint needs a PocketID API key that can read and create users and make login codes, in `GLINT_POCKETID_API_KEY`. In development it's the local PocketID's key that `make secrets` already creates.~~ Glint no longer uses PocketID's admin API.

## Groups

- Admins create, rename, and delete groups, and choose their members. A user can be in any number of groups.
- **Everyone** is a built-in group that every user is in. It can't be renamed, deleted, or have its members changed.
- A user gets the highest level of anything granted to them or to any of their groups.

## Folder Permissions

### Levels

- **Viewer:** see the folder and everything in it.
- **Editor:** also create, change, move, and delete charts, dashboards, and folders inside it.
- **Admin:** also rename the folder, and change its grants.

### Working out access

A user's access to a folder is the highest level granted on that folder, or on any folder above it, to the user or to any of their groups, capped by their role.

So access only grows going down. A grant lower down can add people, or raise their level, but nothing lower down can take access away. A Viewer of Finance › Payroll who is an Editor of Finance can edit Payroll.

Charts and dashboards have the access of the folder they're in.

### Actions

| Action | Needs |
|---|---|
| Open a folder, chart, or dashboard | Viewer on its folder |
| Create a chart, dashboard, or folder in a folder | Editor on that folder |
| Change or delete a chart or dashboard | Editor on its folder |
| Delete a folder | Editor on the folder it's in, or Admin on the folder itself if it's at the top level |
| Move a chart or dashboard | Editor on both folders |
| Move a folder | Admin on the folder, and Editor on the folder it goes into. Moving it to the top level needs the top-level setting to allow the user to create folders there |
| Rename a folder, or change its grants | Admin on the folder |
| Create a folder at the top level | Allowed by the top-level setting |

- Moving a folder can change who has access to it, because it gains the grants of its new parents. As in spec 004, Glint asks first and says who gains access.
- Whoever creates a folder is granted Admin on it, so a folder never starts with no one to manage it. This applies everywhere, including inside someone's My Folder.
- A folder at the top level with no grants is seen only by admins, through Settings › Content.

### The top level

Settings has one switch: **Who can create folders at the top level:** *Editors and admins* (the default) or *Admins only*.

### My Folder

- My Folder starts private to its owner, who is always its Admin. Because access passes down, they're also the Admin of every folder inside it.
- The owner can share My Folder through Share… as Viewer or Editor, but not Admin: My Folder itself always has one Admin.
- Folders inside My Folder follow the same rules as everywhere else. If Ada shares her My Folder with Ben as Editor and Ben creates Q3 in it, Ben is Q3's Admin, and so is Ada. Either can share Q3, at any level.
- Others see it in Browse as **Ada's Folder**, using the owner's name.
- Editors there can add, change, and delete what's inside. It stays in the owner's My Folder.
- Viewers can't create anything, so a Viewer's own My Folder is hidden until their role changes. Folders shared with them still show.
- Moving something out of a My Folder, or into one, changes who can see it, so Glint asks first and says who gains or loses access.

### Browse

- Browse shows My Folder, then other people's folders shared with the user, such as Ada's Folder, then the organization's folders the user has access to.
- A user can have access deep in a tree without having it above: for example, a grant on Finance › Payroll but not on Finance. Browse then shows Finance, and inside it only Payroll. Finance's name is shown, but nothing else in it: not its charts, dashboards, or other folders. The same goes for a folder shared from deep inside someone's My Folder.
- A folder shown only on the way to something else is marked as such, and can't be changed.
- What a user can't do is hidden or disabled with a reason: no New for Viewers, and no Rename or Delete without the access for it.

## Connection Permissions

- An admin grants **Can query** on a connection to users or groups, in Settings › Connections. Admins can query every connection.
- **Can query** means: choose it on the Query page or in the chart editor, see its schema, write and run SQL on it, and list a column's values for a filter.
- The database picker only lists connections the user can query. If they can query none, New › Chart is disabled with the reason, and the Query page says to ask an admin.
- **Running saved content doesn't need it.** Viewing a chart or dashboard runs its saved SQL with folder access alone, or a dashboard would break for anyone who can't write queries. This includes changing filter values, which never changes the SQL.
- **Changing a chart's SQL does need it.** An Editor without Can query on a chart's connection can rename it, move it, and change how it's drawn, but its SQL is read-only and it can't be run with different SQL.
- The values offered for a text filter come from the connection. Someone without Can query gets them through the chart or dashboard the filter belongs to, so a Viewer's dashboard filter still offers them.
- Connections themselves are made, changed, and deleted only by admins.

## Settings

A **Settings** item replaces Connections and Status in the header, for admins only. Its tabs:

- **General:** the top-level folder setting.
- **Users:** everyone with an account, with their name, email, role, groups, and last sign-in, then invitations not yet used. **Invite** asks for a name, an email, a role, and groups. An admin changes a user's role or groups, and deactivates or reactivates them. A search box finds users.
- **Groups:** groups with their member counts. Opening one lists its members, with Add and Remove.
- **Connections:** the Connections page as it is today, plus **Access** on each connection: the users and groups who can query it.
- **Content:** every folder, including ones no one has access to, and every user's My Folder. An admin can open anything here, read-only: they can't change charts, dashboards, or folders from here. What they can change is any folder's grants, including making themselves its Admin, and then work on it from Browse like anyone else. Each visit shows that it's being viewed as an admin.
- **Status:** the Status page as it is today.

## Sharing a Folder

Folder Admins get **Share…** in a folder's menu, and on the folder's page in Browse:

- A search box for users and groups, a level, and **Add**.
- The grants on this folder, each with a level and a remove button.
- **From folders above:** grants this folder inherits, which can't be lowered here. A level below what's inherited isn't offered.
- A note beside anyone whose role caps them lower than the grant, such as "Viewer role: can only view".

## Design

### Glint database

| Change | What |
|---|---|
| `users` | `role` (`admin`, `editor`, `viewer`), `deactivated_at` |
| `groups` | Name, and whether it's Everyone |
| `group_members` | Group and user |
| `folder_grants` | Folder, either a user or a group, and a level |
| `connection_grants` | Connection, either a user or a group, and `query` as its only level for now |
| `invitations` | Name, email, role, groups, ~~the PocketID user ID and whether Glint created it~~, the link's hash and expiry, who invited, when, and when it was used |
| `settings` | One row: who can create top-level folders |

- Each grant names a user or a group, never both, as a check constraint enforces. A user or group appears at most once on each folder or connection.
- Everyone's membership is implied, not stored, so new users are in it without a write.
- `folders.owner_id` stays for My Folders, and makes the owner their Admin. Grants on a My Folder itself are Viewer or Editor only, which `internal/access` enforces. Folders inside it take any grant.
- An invitation's email is unique among those not yet used, ignoring case.
- Signing in matches an invitation by its link's token ~~and by PocketID's user ID, which is the OIDC subject~~ alone ([Sign in without PocketID](20261223144432-sign-in-without-pocketid.md)). The token goes along in the sign-in cookie, which scripts can't read.

**Existing installs.** So nothing changes on the day this ships:

- The user with the earliest `users.created_at` becomes an Admin, so there's always at least one; everyone else becomes an Editor.
- Everyone gets Editor on each existing top-level folder, so they can still work in every folder. Renaming, moving, and deleting a folder at the top now need Admin, which each existing folder's creator gets, as new folders' creators do.
- Everyone gets Can query on each existing connection.
- Admins then tighten from there.

### Checking access

- One package, `internal/access`, answers every question: a user's role, their groups, their level on a folder, and whether they can query a connection. Nothing else reads the grant tables.
- A folder's level comes from one query: a recursive walk up its parents, joined to the grants for the user and their groups, taking the highest, then capping by role.
- `folders.CanAccess` becomes `access.Folder(ctx, user, folderID, need)`, and fails with PermissionDenied for anything below `need`. Every folder, chart, and dashboard method states what it needs.
- Lists, such as `ListFolders` and Browse's contents, filter in SQL, not after loading.
- The session carries the user's ID only. Role and groups are read on each request, so a change applies at once, without signing out.
- Something a user can't see and something that doesn't exist both return NotFound, so IDs don't reveal what exists.

### API (ConnectRPC)

- `SettingsService`: get and set General; list, update, deactivate, and reactivate users; create, change, resend, and revoke invitations, and make a new link to copy; create, rename, and delete groups, and change their members. Admins only.
- Signing in refuses anyone without an account or an invitation, before a session is made.
- The SQL of a chart is left out of what the API returns to a Viewer.
- `FolderService.GetGrants` and `SetGrants`, for folder Admins. `GetGrants` also returns the inherited grants.
- `ConnectionService.GetGrants` and `SetGrants`, for admins.
- `ContentService`, for admins: every folder, and reading or regranting any of them.
- `SessionService.GetCurrentUser` also returns the role, so the website knows what to show. The website only hides; the server always decides.
- `ListConnections` returns only connections the user can query, except in Settings.

- ~~`internal/pocketid` is the only package that calls PocketID's admin API. It never logs the API key or login codes.~~ Removed with PocketID's admin API.
- `internal/email` sends email, or logs it with `GLINT_EMAIL=log`.
- `/invite/<token>` is the one page that works without a session. It shows an expired or used link as such, without saying whose it was.

### Website

- The header shows Settings to admins, and no Connections or Status.
- Pages hide or disable what the user's role and access don't allow, with the reason in a tooltip.
- A Viewer opening a chart sees the chart, its filters, and its results table, but no SQL, chart editor, or Save.
- An Editor or Admin with only Viewer access to a chart sees its SQL, read-only, but no Save. One with Editor access but no Can query on its connection can change the chart, but its SQL is read-only.

## Acceptance Criteria

- [ ] The first user to sign in to a new Glint is an Admin. After that, only invited people can sign in, and they get the role and groups they were invited with.
- [ ] Inviting someone ~~creates their PocketID user if there isn't one, and~~ emails them a link that lasts 7 days. With `GLINT_EMAIL=log` the email, link included, appears in the terminal.
- [ ] Opening the link lets a new person ~~add a passkey in PocketID~~ create a passkey in Glint, or continue with the identity provider, and arrive in Glint signed in.
- [ ] An admin can resend, copy, and revoke an invitation. Resending or copying makes a new link, and the old link, like a revoked one, no longer works.
- [ ] Someone signing in without an invitation is refused, and told the email they signed in with.
- [ ] An admin can change a user's role and groups, and deactivate them. The last Admin can't be demoted or deactivated. A deactivated user is signed out and can't sign in.
- [ ] Admins can create, rename, and delete groups, and change their members. Everyone can't be changed, and includes every user.
- [ ] A folder Admin can grant users and groups Viewer, Editor, or Admin on a folder, and sees what it inherits.
- [ ] Access is the highest grant on the folder or above it, to the user or their groups, capped by role. A grant lower down never takes access away.
- [ ] Each action in the table above is refused, by the API as well as the page, without the access it needs.
- [ ] A Viewer can't create or change anything anywhere, whatever they're granted.
- [ ] Browse shows only folders the user has access to. A folder granted deep in a tree shows inside its parents, which show nothing else.
- [ ] A user can share their My Folder as Viewer or Editor but never Admin. Others see it as "Name's Folder". Someone who creates a folder inside it is that folder's Admin.
- [ ] Viewers never get a chart's SQL, from the page or the API. Editors and Admins with Viewer access see it read-only.
- [ ] The top-level setting decides who can create top-level folders.
- [ ] The database picker lists only connections the user can query, and the API refuses queries, schemas, and filter values on others.
- [ ] Viewing a chart or dashboard, and changing its filter values, works without Can query on its connection.
- [ ] An Editor without Can query on a chart's connection can't change its SQL.
- [ ] Settings has General, Users, Groups, Connections, Content, and Status, and is refused to anyone but an Admin.
- [ ] In Settings › Content, an admin can see every folder and give themselves access to it.
- [ ] On an existing install, after the upgrade, everyone can do what they could before.
- [ ] Every API method checks access through `internal/access`. A test fails if one doesn't.

## Testing

Access rules get table tests against a real Postgres: each role, each level, inherited and direct grants, groups, and Everyone. A test calls every API method as a user with no access and expects a refusal, so a new method can't forget its check. The pages are checked in a real browser as each role.

## Build Order

1. **Roles and Settings:** roles, the first admin, invitations through PocketID's API, email, deactivating, the `settings` row, Settings with General, Users, Connections, and Status, and admin-only checks on connections. Existing users get their roles.
2. **Groups:** groups, members, Everyone, Settings › Groups, and groups on invitations.
3. **Folder permissions:** `internal/access`, grants, checks on every folder, chart, and dashboard method, Browse, Share…, sharing My Folders, the top-level setting, and the grants that keep existing installs as they were.
4. **Roles on the pages:** Viewers see charts and dashboards read-only, and buttons say why they're unavailable.
5. **Connection permissions:** grants, the picker, and checks on queries, schemas, and filter values.
6. **Settings › Content.**

## Decisions

1. Admins reach all content through Settings › Content.
2. Glint is invitation only. An invitation sets the role, and optionally groups. Glint creates the PocketID user and emails the invitation, or logs it in development.
3. There's always at least one Admin. On an existing install, the first user becomes it, and everyone keeps what they can do today.
4. A folder granted deep in a tree shows inside its parents, whose names show but nothing else in them.
5. An Editor without Can query on a chart's connection can change the chart, but not its SQL.
6. Viewers never see SQL. Editors and Admins see it wherever they have Viewer access.
7. A My Folder can be shared, as Viewer or Editor. Its owner is always its only Admin, and others see it as "Name's Folder". Folders inside it follow the usual rules: their creator is their Admin.
8. Invitation links last 7 days, and can be resent.
