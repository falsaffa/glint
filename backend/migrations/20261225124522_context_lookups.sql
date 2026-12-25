-- +goose Up
-- Words that AI apps looked up and the organization hasn't defined, so that
-- admins see what to define. The question and its SQL are never kept. See
-- docs/specs/20261224090028-context.md.
CREATE TABLE context_lookups (
    -- In small letters. Plurals and typos are matched when the list is read.
    word          text NOT NULL CHECK (length(word) BETWEEN 1 AND 100),
    -- What the app was going to query. Null if it didn't say.
    connection_id uuid REFERENCES connections (id) ON DELETE CASCADE,
    user_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    times         integer NOT NULL DEFAULT 1,
    first_at      timestamptz NOT NULL DEFAULT now(),
    last_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE NULLS NOT DISTINCT (user_id, word, connection_id)
);

CREATE INDEX context_lookups_last_at_idx ON context_lookups (last_at);
CREATE INDEX context_lookups_connection_id_idx ON context_lookups (connection_id);

-- Words that an admin said need no definition.
CREATE TABLE context_unneeded_words (
    word      text PRIMARY KEY,
    marked_by uuid REFERENCES users (id) ON DELETE SET NULL,
    marked_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE context_unneeded_words;
DROP TABLE context_lookups;
