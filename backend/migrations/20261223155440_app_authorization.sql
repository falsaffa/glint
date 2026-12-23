-- +goose Up

-- Glint is the authorization server for AI apps. app_clients holds what each
-- app said about itself in its metadata document, when Glint last fetched it.
CREATE TABLE app_clients (
    client_id     text PRIMARY KEY CHECK (length(client_id) BETWEEN 1 AND 2000),
    name          text NOT NULL,
    redirect_uris text[] NOT NULL,
    fetched_at    timestamptz NOT NULL DEFAULT now()
);

-- Someone's approval of an app. Disconnecting deletes it, and with it every
-- token it gave. scopes is everything they've let it do, for Connected apps.
CREATE TABLE app_grants (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    client_id    text NOT NULL,
    client_name  text NOT NULL,
    scopes       text[] NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    UNIQUE (user_id, client_id)
);

-- Codes, access tokens, and refresh tokens, only as hashes. Each has the
-- scopes of the approval it came from, since the same app may be connected
-- twice, once only to read. A code remembers its PKCE challenge and
-- destination. Used codes and refresh tokens are kept until they expire, so a
-- second use can be told from a made-up one.
CREATE TABLE app_tokens (
    token_hash     bytea PRIMARY KEY,
    kind           text NOT NULL CHECK (kind IN ('code', 'access', 'refresh')),
    grant_id       uuid NOT NULL REFERENCES app_grants (id) ON DELETE CASCADE,
    scopes         text[] NOT NULL,
    code_challenge text,
    redirect_uri   text,
    expires_at     timestamptz NOT NULL,
    used_at        timestamptz,
    CHECK ((kind = 'code') = (code_challenge IS NOT NULL AND redirect_uri IS NOT NULL))
);
CREATE INDEX app_tokens_grant_id_idx ON app_tokens (grant_id);
CREATE INDEX app_tokens_expires_at_idx ON app_tokens (expires_at);

-- +goose Down
DROP TABLE app_tokens;
DROP TABLE app_grants;
DROP TABLE app_clients;
