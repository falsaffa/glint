-- +goose Up
-- What the organization's words mean, and how its numbers are worked out, for
-- everyone who queries its data and their AI apps. See
-- docs/specs/20261224090028-context.md.
CREATE TABLE context_entries (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    type        text NOT NULL CHECK (type IN ('glossary', 'segment', 'metric', 'note', 'preference')),
    -- Definitions can't share a name where they apply, which the store checks.
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    other_names text[] NOT NULL DEFAULT '{}',
    meaning     text NOT NULL CHECK (length(meaning) BETWEEN 1 AND 1000),
    -- True of the whole business, on connections added later too. Otherwise it
    -- applies on those in context_connections.
    everywhere  boolean NOT NULL,
    version     bigint NOT NULL DEFAULT 1,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE context_connections (
    entry_id      uuid NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
    connection_id uuid NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    PRIMARY KEY (entry_id, connection_id)
);

CREATE INDEX context_connections_connection_id_idx ON context_connections (connection_id);

-- A segment's condition for a connection. It outlives the connection, as
-- charts do, and asks for another.
CREATE TABLE context_segments (
    entry_id      uuid NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
    position      integer NOT NULL,
    connection_id uuid REFERENCES connections (id) ON DELETE SET NULL,
    schema_name   text NOT NULL,
    table_name    text NOT NULL,
    condition     text NOT NULL CHECK (condition <> ''),
    PRIMARY KEY (entry_id, position),
    UNIQUE (entry_id, connection_id)
);

CREATE INDEX context_segments_connection_id_idx ON context_segments (connection_id);

-- A metric's own chart for a connection. It isn't in Browse, and has no link
-- to the saved chart it may have been copied from.
CREATE TABLE context_charts (
    entry_id      uuid NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
    position      integer NOT NULL,
    connection_id uuid REFERENCES connections (id) ON DELETE SET NULL,
    sql           text NOT NULL,
    config        jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
    filters       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(filters) = 'array'),
    -- Whether its periods can be added up into longer ones.
    adds_up       boolean NOT NULL,
    PRIMARY KEY (entry_id, position),
    UNIQUE (entry_id, connection_id)
);

CREATE INDEX context_charts_connection_id_idx ON context_charts (connection_id);

-- The tables an entry is about: those a note names, a segment's, and those a
-- metric's SQL reads.
CREATE TABLE context_tables (
    entry_id      uuid NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
    connection_id uuid NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
    schema_name   text NOT NULL,
    table_name    text NOT NULL,
    PRIMARY KEY (entry_id, connection_id, schema_name, table_name)
);

CREATE INDEX context_tables_connection_id_idx ON context_tables (connection_id);

-- Every version of an entry, the latest included, as it was saved.
CREATE TABLE context_versions (
    entry_id uuid NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
    version  bigint NOT NULL,
    content  jsonb NOT NULL,
    reason   text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
    saved_by uuid REFERENCES users (id) ON DELETE SET NULL,
    saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (entry_id, version)
);

-- +goose Down
DROP TABLE context_versions;
DROP TABLE context_tables;
DROP TABLE context_charts;
DROP TABLE context_segments;
DROP TABLE context_connections;
DROP TABLE context_entries;
