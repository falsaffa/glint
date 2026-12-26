-- +goose Up
-- Who did what in Glint, newest last. IDs aren't foreign keys and names are as
-- they were, so an entry outlives what it's about.
CREATE TABLE audit_events (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at  timestamptz NOT NULL DEFAULT now(),
    -- What the page filters by, such as sharing, and what happened.
    kind        text NOT NULL,
    action      text NOT NULL,
    actor_kind  text NOT NULL CHECK (actor_kind IN ('user', 'identity_provider', 'command', 'unknown')),
    actor_id    text NOT NULL DEFAULT '',
    actor_name  text NOT NULL DEFAULT '',
    actor_email text NOT NULL DEFAULT '',
    -- The AI app that did it for them, through MCP.
    app         text NOT NULL DEFAULT '',
    target_kind text NOT NULL DEFAULT '',
    target_id   text NOT NULL DEFAULT '',
    target_name text NOT NULL DEFAULT '',
    -- The users it's about, such as those something was shared with.
    about       text[] NOT NULL DEFAULT '{}',
    detail      text NOT NULL DEFAULT '',
    -- What it was before and after: [{"what", "before", "after"}].
    changes     jsonb NOT NULL DEFAULT '[]',
    ip          text NOT NULL DEFAULT '',
    browser     text NOT NULL DEFAULT ''
);

CREATE INDEX audit_events_created_idx ON audit_events (created_at);
CREATE INDEX audit_events_kind_idx ON audit_events (kind, id);
CREATE INDEX audit_events_actor_idx ON audit_events (actor_id, id);
CREATE INDEX audit_events_about_idx ON audit_events USING gin (about);
-- Finds whether someone opened the same thing within the hour.
CREATE INDEX audit_events_recent_idx ON audit_events (action, target_id, created_at);

-- Each different SQL once, by its hash, since dashboards run the same SQL often.
CREATE TABLE audit_sql (
    hash bytea PRIMARY KEY,
    sql  text NOT NULL
);

-- The queries people ran, if an admin turned that on. Never their results, nor
-- the database's messages, which can quote them.
CREATE TABLE audit_queries (
    event_id    bigint PRIMARY KEY REFERENCES audit_events (id) ON DELETE CASCADE,
    sql_hash    bytea NOT NULL REFERENCES audit_sql (hash),
    -- Filter values, as the API writes them.
    filters     jsonb NOT NULL DEFAULT '[]',
    -- The chart or dashboard it was for, if any.
    for_kind    text NOT NULL DEFAULT '',
    for_id      text NOT NULL DEFAULT '',
    for_name    text NOT NULL DEFAULT '',
    -- Started until it ends, so one that never did still says so.
    outcome     text NOT NULL DEFAULT 'started' CHECK (outcome IN ('started', 'worked', 'failed', 'cancelled', 'refused')),
    error_code  text NOT NULL DEFAULT '',
    rows        integer,
    duration_ms bigint
);

CREATE INDEX audit_queries_sql_idx ON audit_queries (sql_hash);

ALTER TABLE settings
    ADD COLUMN audit_enabled boolean NOT NULL DEFAULT true,
    -- Off until an admin turns it on, since SQL can have personal details in it.
    ADD COLUMN audit_queries boolean NOT NULL DEFAULT false,
    ADD COLUMN audit_days    integer NOT NULL DEFAULT 30 CHECK (audit_days BETWEEN 7 AND 3650);

-- Admins are told when the audit log is turned off or keeps less.
ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder', 'context', 'suggestion', 'audit_log'));

-- +goose Down
DELETE FROM notifications WHERE target_kind = 'audit_log';
ALTER TABLE notifications DROP CONSTRAINT notifications_target_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_target_kind_check
    CHECK (target_kind IN ('user', 'group', 'chart', 'dashboard', 'folder', 'context', 'suggestion'));
ALTER TABLE settings DROP COLUMN audit_enabled, DROP COLUMN audit_queries, DROP COLUMN audit_days;
DROP TABLE audit_queries;
DROP TABLE audit_sql;
DROP TABLE audit_events;
