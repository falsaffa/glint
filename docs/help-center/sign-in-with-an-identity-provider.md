# Sign in with an identity provider

People sign in with passkeys, which Glint keeps itself. Glint never stores passwords. To let them sign in with your own identity provider too, such as Okta, Microsoft Entra, Keycloak, or PocketID, an Admin adds it in **Settings › Sign-in**, with no restart:

1. Choose its name, which its buttons show, such as `Acme SSO`. The dialog shows the callback that name gives, such as `https://glint.example.com/auth/oidc/acme-sso/callback`.
2. Register Glint at the provider as a web app (a confidential client) with that callback, and the scopes `openid profile email`.
3. Enter the provider's issuer address, and the client ID and secret it gave Glint. Glint checks it can read the provider before saving, and keeps the secret encrypted.

A Glint can have several. People still join by invitation, unless a provider adds them through SCIM, below.

A Glint that used `GLINT_POCKETID_*` settings won't start until they're removed. Add the same PocketID in Settings › Sign-in, as the first provider, and its people go on signing in as before.

## Deactivate people when they leave, with SCIM

With SCIM, the identity provider deactivates people in Glint when it takes Glint away from them, or when they leave, and Glint signs them out at once. In Settings › Sign-in, choose **Set up SCIM…** in the provider's menu. Glint shows its SCIM address, such as `https://glint.example.com/scim/v2`, and a token, once. In the provider, turn on SCIM provisioning for Glint with them:

- **Okta:** in Glint's app, choose SCIM 2.0, with `userName` as the unique identifier for users, and turn on Create Users, Update User Attributes, and Deactivate Users.
- **Microsoft Entra:** in Glint's enterprise app, set Provisioning to Automatic, with the address as the Tenant URL and the token as the Secret Token.

The provider manages the people it assigns Glint to who have a Glint account, matched by email, and Settings › Users marks them. By default, new people still need an invitation. To let the provider add them, tick **Add the people it assigns Glint to**, and choose whether they're Viewers or Editors. They sign in with the provider, with no invitation, as long as it says who they are in a way Glint can trust: `externalId` is their subject there, as with Okta, or their email is verified. Microsoft Entra does neither by default, so give the people it adds a sign-in link from Settings › Users the first time, and they link Entra on their Account page. If the provider reactivates someone, Glint reactivates them only if SCIM was what deactivated them. SCIM never deactivates the last active Admin.
