---
kind: added
---

**Email is set up in Settings › Email**, with your own mail server or email service, and with no restart. Saving sends you a test email, and if the mail server refuses it, Glint says why and saves nothing. Enter a username and password if your mail server needs them. The password is kept encrypted, and the other Admins are told when the settings change.

Glint emails what it did before: invitations, and links to add a way to sign in.

## Before you upgrade

If `GLINT_EMAIL`, `GLINT_EMAIL_PASSWORD`, or `GLINT_EMAIL_FROM` is set, note what they hold and remove them. Glint won't start while they're set. Then enter the same mail server in Settings › Email. Until you do, Glint sends no email, and Admins copy invitation links instead.
