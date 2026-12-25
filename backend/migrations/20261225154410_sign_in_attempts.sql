-- +goose Up

-- Each sign-in with an identity provider that's under way, kept until the
-- provider sends the browser back, or it expires. The browser holds only the
-- ID, so it can't change what the sign-in is for. It's deleted when used, so a
-- callback can't be replayed.
CREATE TABLE sign_in_attempts (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The provider's ID, which may be removed before the attempt ends.
    provider   text NOT NULL,
    state      text NOT NULL,
    nonce      text NOT NULL,
    verifier   text NOT NULL,
    -- What it's for beyond signing in, or '' for nothing.
    kind       text NOT NULL CHECK (kind IN ('', 'invite', 'setup', 'link', 'add')),
    -- Who began adding the identity to their account. Only they can finish.
    user_id    uuid REFERENCES users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    CHECK ((kind = 'add') = (user_id IS NOT NULL))
);
CREATE INDEX sign_in_attempts_expires_at_idx ON sign_in_attempts (expires_at);
CREATE INDEX sign_in_attempts_user_id_idx ON sign_in_attempts (user_id);

-- +goose Down
DROP TABLE sign_in_attempts;
