-- +goose Up
-- Whether an identity provider may add people through SCIM, and the role they
-- get. Admins are made only by Admins.
ALTER TABLE identity_providers
    ADD COLUMN scim_adds_people boolean NOT NULL DEFAULT false,
    ADD COLUMN scim_role        text NOT NULL DEFAULT 'viewer' CHECK (scim_role IN ('viewer', 'editor'));

-- The provider made the account, so it may become their way in on their first
-- sign-in with it.
ALTER TABLE scim_links ADD COLUMN made_by_scim boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE scim_links DROP COLUMN made_by_scim;
ALTER TABLE identity_providers DROP COLUMN scim_role, DROP COLUMN scim_adds_people;
