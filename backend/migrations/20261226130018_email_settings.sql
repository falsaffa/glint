-- +goose Up
-- The mail server that Glint's email goes through, which Admins set up in
-- Settings › Email. No row means Glint sends no email.
CREATE TABLE email_settings (
    id           boolean PRIMARY KEY DEFAULT true CHECK (id),
    server       text NOT NULL CHECK (server <> ''),
    port         integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
    encryption   text NOT NULL CHECK (encryption IN ('starttls', 'tls', 'none')),
    username     text NOT NULL DEFAULT '',
    -- Encrypted, and null without a username.
    password     bytea,
    from_address text NOT NULL CHECK (from_address <> ''),
    from_name    text NOT NULL DEFAULT '',
    reply_to     text NOT NULL DEFAULT '',
    updated_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    last_sent_at timestamptz,
    -- Why the last email wasn't sent, or empty if it was.
    problem      text NOT NULL DEFAULT '',
    problem_at   timestamptz,
    CHECK ((username = '') = (password IS NULL)),
    -- A password is never sent unencrypted.
    CHECK (encryption <> 'none' OR username = '')
);

ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder', 'context', 'suggestion', 'audit_log', 'email'));

-- +goose Down
DELETE FROM notifications WHERE target_kind = 'email';
ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder', 'context', 'suggestion', 'audit_log'));
DROP TABLE email_settings;
