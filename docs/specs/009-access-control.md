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
- Permissions on a single chart or dashboard, separate from its folder.
- Sending invitations by email. Glint doesn't send email; an admin tells the person to sign in.
- Roles or groups taken from PocketID's own groups.
- An audit log of who changed what.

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
- **The first admin.** On a new Glint, with no users yet, the first person to sign in becomes an Admin. After that, Glint is invitation only.
- **At least one Admin.** The last Admin can't be demoted or deactivated.

## Invitations

- An admin invites someone in Settings › Users with their email, their role, and optionally the groups they join.
- When someone signs in through PocketID for the first time, Glint looks for an invitation to the email PocketID gives, ignoring case. If there is one, their account is made with its role and groups, and the invitation is used up. If there isn't, they're refused with a page that says so and shows the email they signed in with, so they can ask an admin.
- Invitations don't expire. Users lists those not yet used, and an admin can change or revoke them.
- Glint doesn't send email: the admin tells the person to sign in at Glint's address.
- This trusts PocketID's email for each user, which PocketID's admins set. Glint never lets someone choose the email it matches.
- People who already use Glint keep their accounts; they don't need an invitation.
- **Deactivating** a user signs them out everywhere and refuses their next sign-in. Their content stays where it is. Their My Folder is kept and can be reached through Settings › Content.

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
| Move a folder | Admin on the folder, and Editor on where it goes, or the top level's rule below |
| Rename a folder, or change its grants | Admin on the folder |
| Create a folder at the top level | Allowed by the top-level setting |

- Moving a folder can change who has access to it, because it gains the grants of its new parents. As in spec 004, Glint asks first and says who gains access.
- Whoever creates a folder is granted Admin on it, so a folder never starts with no one to manage it. That only ever adds access, so it's allowed anywhere, except inside someone's My Folder, where the owner is already the only Admin.
- A folder at the top level with no grants is seen only by admins, through Settings › Content.

### The top level

Settings has one switch: **Who can create folders at the top level:** *Editors and admins* (the default) or *Admins only*.

### My Folder

- My Folder starts private to its owner, who is always its Admin, and the Admin of every folder inside it.
- The owner can share My Folder, or any folder inside it, through Share…, as with any folder. They can grant users and groups Viewer or Editor there, but never Admin: no one else is ever an Admin anywhere in someone's My Folder.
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
- **Users:** everyone with an account, with their name, email, role, groups, and last sign-in, then invitations not yet used. **Invite** asks for an email, a role, and groups. An admin changes a user's role or groups, and deactivates or reactivates them. A search box finds users.
- **Groups:** groups with their member counts. Opening one lists its members, with Add and Remove.
- **Connections:** the Connections page as it is today, plus **Access** on each connection: the users and groups who can query it.
- **Content:** every folder, including ones no one has access to, and every user's My Folder, read-only. From here an admin can open anything, and change any folder's grants, including making themselves its Admin. Each visit shows that it's being viewed as an admin.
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
| `invitations` | Email, role, groups, who invited, when, and when it was used |
| `settings` | One row: who can create top-level folders |

- Each grant names a user or a group, never both, as a check constraint enforces. A user or group appears at most once on each folder or connection.
- Everyone's membership is implied, not stored, so new users are in it without a write.
- `folders.owner_id` stays for My Folders, and makes the owner their Admin. Grants on a My Folder tree are Viewer or Editor only, which `internal/access` enforces.
- An invitation's email is unique among those not yet used, ignoring case.

**Existing installs.** So nothing changes on the day this ships:

- The first user who signed in becomes an Admin, so there's always at least one; everyone else becomes an Editor.
- Everyone gets Editor on each existing top-level folder, which is what everyone has today.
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

- `SettingsService`: get and set General; list, update, deactivate, and reactivate users; create, change, and revoke invitations; create, rename, and delete groups, and change their members. Admins only.
- Signing in refuses anyone without an account or an invitation, before a session is made.
- The SQL of a chart is left out of what the API returns to a Viewer.
- `FolderService.GetGrants` and `SetGrants`, for folder Admins. `GetGrants` also returns the inherited grants.
- `ConnectionService.GetGrants` and `SetGrants`, for admins.
- `ContentService`, for admins: every folder, and reading or regranting any of them.
- `SessionService.GetCurrentUser` also returns the role, so the website knows what to show. The website only hides; the server always decides.
- `ListConnections` returns only connections the user can query, except in Settings.

### Website

- The header shows Settings to admins, and no Connections or Status.
- Pages hide or disable what the user's role and access don't allow, with the reason in a tooltip.
- A Viewer opening a chart sees the chart, its filters, and its results table, but no SQL, chart editor, or Save.
- An Editor or Admin with only Viewer access to a chart sees its SQL, read-only, but no Save. One with Editor access but no Can query on its connection can change the chart, but its SQL is read-only.

## Acceptance Criteria

- [ ] The first user to sign in to a new Glint is an Admin. After that, only invited people can sign in, and they get the role and groups they were invited with.
- [ ] Someone signing in without an invitation is refused, and told the email they signed in with.
- [ ] An admin can change a user's role and groups, and deactivate them. The last Admin can't be demoted or deactivated. A deactivated user is signed out and can't sign in.
- [ ] Admins can create, rename, and delete groups, and change their members. Everyone can't be changed, and includes every user.
- [ ] A folder Admin can grant users and groups Viewer, Editor, or Admin on a folder, and sees what it inherits.
- [ ] Access is the highest grant on the folder or above it, to the user or their groups, capped by role. A grant lower down never takes access away.
- [ ] Each action in the table above is refused, by the API as well as the page, without the access it needs.
- [ ] A Viewer can't create or change anything anywhere, whatever they're granted.
- [ ] Browse shows only folders the user has access to. A folder granted deep in a tree shows inside its parents, which show nothing else.
- [ ] A user can share their My Folder, or folders in it, as Viewer or Editor but never Admin. Others see it as "Name's Folder".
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

1. **Roles and Settings:** roles, the first admin, invitations, deactivating, the `settings` row, Settings with General, Users, Connections, and Status, and admin-only checks on connections. Existing users get their roles.
2. **Groups:** groups, members, Everyone, Settings › Groups, and groups on invitations.
3. **Folder permissions:** `internal/access`, grants, checks on every folder, chart, and dashboard method, Browse, Share…, sharing My Folders, the top-level setting, and the grants that keep existing installs as they were.
4. **Roles on the pages:** Viewers see charts and dashboards read-only, and buttons say why they're unavailable.
5. **Connection permissions:** grants, the picker, and checks on queries, schemas, and filter values.
6. **Settings › Content.**

## Decisions

1. Admins reach all content through Settings › Content.
2. Glint is invitation only. An invitation sets the role, and optionally groups.
3. There's always at least one Admin. On an existing install, the first user becomes it, and everyone keeps what they can do today.
4. A folder granted deep in a tree shows inside its parents, whose names show but nothing else in them.
5. An Editor without Can query on a chart's connection can change the chart, but not its SQL.
6. Viewers never see SQL. Editors and Admins see it wherever they have Viewer access.
7. A My Folder can be shared, as Viewer or Editor. Its owner is always its only Admin, and others see it as "Name's Folder".
