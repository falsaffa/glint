-- +goose Up
-- The OpenID Connect providers people may sign in with, which Admins set up in
-- Settings › Sign-in. Identities name a provider by its issuer.
CREATE TABLE identity_providers (
    id            text PRIMARY KEY CHECK (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(id) <= 40),
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    issuer        text NOT NULL UNIQUE,
    client_id     text NOT NULL CHECK (client_id <> ''),
    -- Sealed with GLINT_ENCRYPTION_KEY, as connection passwords are.
    client_secret bytea NOT NULL,
    enabled       boolean NOT NULL DEFAULT true,
    created_by    uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE identity_providers;
