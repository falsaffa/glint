-- +goose Up

-- A person's identities at sign-in providers. Until now each user had exactly
-- one, in users.provider and users.subject. Someone who signs in only with
-- passkeys has none. issuer is the provider's issuer URL; rows copied here say
-- 'pocketid' until Glint, on startup, puts in the issuer of its PocketID.
CREATE TABLE identities (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    issuer       text NOT NULL,
    subject      text NOT NULL,
    -- The email the provider last gave, to show which account is linked.
    email        text NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    UNIQUE (issuer, subject)
);
CREATE INDEX identities_user_id_idx ON identities (user_id);

INSERT INTO identities (user_id, issuer, subject, email, created_at, last_used_at)
SELECT id, provider, subject, email, created_at, last_sign_in_at FROM users;

ALTER TABLE users DROP COLUMN provider, DROP COLUMN subject;

-- Passkeys that Glint registered. credential is the WebAuthn credential record,
-- public key and sign count included. It holds no secret.
CREATE TABLE passkeys (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id bytea NOT NULL UNIQUE,
    credential    jsonb NOT NULL,
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_used_at  timestamptz
);
CREATE INDEX passkeys_user_id_idx ON passkeys (user_id);

-- Each challenge Glint sent for a passkey, kept until it's answered or
-- expires. It's deleted when used, so an answer can't be replayed.
CREATE TABLE passkey_challenges (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    purpose    text NOT NULL CHECK (purpose IN ('sign_in', 'setup', 'link', 'add')),
    data       jsonb NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX passkey_challenges_expires_at_idx ON passkey_challenges (expires_at);

-- Links that make the first Admin (setup), or let someone add a way in
-- (sign_in). Only a hash of the token is stored.
CREATE TABLE sign_in_links (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    purpose    text NOT NULL CHECK (purpose IN ('setup', 'sign_in')),
    token_hash bytea NOT NULL UNIQUE,
    -- Who a sign-in link is for. A setup link is for nobody yet.
    user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    used_at    timestamptz,
    CHECK ((purpose = 'setup') = (user_id IS NULL))
);
-- One link at a time for each person, and one setup link.
CREATE UNIQUE INDEX sign_in_links_open_idx ON sign_in_links (coalesce(user_id::text, 'setup')) WHERE used_at IS NULL;

-- +goose Down
DROP TABLE sign_in_links;
DROP TABLE passkey_challenges;
DROP TABLE passkeys;
ALTER TABLE users ADD COLUMN provider text, ADD COLUMN subject text;
UPDATE users SET provider = i.issuer, subject = i.subject
FROM (SELECT DISTINCT ON (user_id) user_id, issuer, subject FROM identities ORDER BY user_id, created_at) i
WHERE i.user_id = users.id;
DROP TABLE identities;
