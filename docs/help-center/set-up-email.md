# Set up email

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
