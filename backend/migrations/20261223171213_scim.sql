-- +goose Up
-- An identity provider's SCIM token, stored only as a hash, and a problem
-- Settings › Sign-in shows until SCIM next changes someone.
ALTER TABLE identity_providers
    ADD COLUMN scim_token_hash bytea UNIQUE,
    ADD COLUMN scim_problem    text NOT NULL DEFAULT '';

-- The people a provider manages through SCIM. It sees and changes only these.
CREATE TABLE scim_links (
    provider_id         text NOT NULL REFERENCES identity_providers (id) ON DELETE CASCADE,
    user_id             uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    -- The provider's own ID for them, if it gave one.
    external_id         text NOT NULL DEFAULT '',
    -- SCIM deactivated them, so SCIM may reactivate them. An Admin's
    -- deactivating stands.
    deactivated_by_scim boolean NOT NULL DEFAULT false,
    -- The provider deleted them. They're deactivated, and it no longer sees them.
    removed             boolean NOT NULL DEFAULT false,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider_id, user_id)
);
CREATE INDEX scim_links_user_idx ON scim_links (user_id);

-- +goose Down
DROP TABLE scim_links;
ALTER TABLE identity_providers DROP COLUMN scim_problem, DROP COLUMN scim_token_hash;
