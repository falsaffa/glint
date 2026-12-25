-- +goose Up
-- A document: a write-up in a folder, with a body of blocks from top to
-- bottom. Its charts are copies, never links to saved charts, and query
-- results are never stored. See docs/specs/20261225120216-documents.md.
CREATE TABLE documents (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Refuses to delete a folder that still has documents.
    folder_id    uuid NOT NULL REFERENCES folders (id),
    name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    description  text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    -- The days it's about, if any, both ends included.
    period_start date,
    period_end   date,
    -- What it's about, for search and AI apps. Not shown on the page.
    tags         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 20),
    version      bigint NOT NULL DEFAULT 1,
    created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    -- The AI app that made it through MCP, by its name, or empty if a person did.
    created_with text NOT NULL DEFAULT '' CHECK (length(created_with) <= 200),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((period_start IS NULL) = (period_end IS NULL)),
    CHECK (period_end >= period_start)
);

CREATE INDEX documents_folder_id_idx ON documents (folder_id);
CREATE INDEX documents_created_by_idx ON documents (created_by);
CREATE INDEX documents_updated_by_idx ON documents (updated_by);

-- One block of a document's body: text, a row of one or two figures, or a
-- card that links to another item.
CREATE TABLE document_blocks (
    id                uuid PRIMARY KEY,
    document_id       uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    position          integer NOT NULL CHECK (position >= 0),
    kind              text NOT NULL CHECK (kind IN ('text', 'row', 'link')),
    -- Text: Markdown, as written.
    markdown          text CHECK (length(markdown) BETWEEN 1 AND 20000),
    -- A row: its height in pixels, if it has one, and the left figure's share
    -- of the width, in twelfths.
    height            integer CHECK (height BETWEEN 200 AND 800 AND height % 40 = 0),
    split             integer CHECK (split BETWEEN 3 AND 9),
    -- A link: the kind of item, and the item while it exists. Deleting the item
    -- clears its id and keeps the kind, so the card can say what was deleted.
    link_kind         text CHECK (link_kind IN ('chart', 'dashboard', 'document')),
    link_chart_id     uuid REFERENCES charts (id) ON DELETE SET NULL,
    link_dashboard_id uuid REFERENCES dashboards (id) ON DELETE SET NULL,
    link_document_id  uuid REFERENCES documents (id) ON DELETE SET NULL,
    CHECK (kind = 'text' OR markdown IS NULL),
    CHECK (kind <> 'text' OR markdown IS NOT NULL),
    CHECK (kind = 'row' OR (height IS NULL AND split IS NULL)),
    CHECK (kind <> 'row' OR split IS NOT NULL),
    CHECK (kind = 'link' OR (link_kind IS NULL AND num_nonnulls(link_chart_id, link_dashboard_id, link_document_id) = 0)),
    CHECK (kind <> 'link' OR link_kind IS NOT NULL),
    CHECK (num_nonnulls(link_chart_id, link_dashboard_id, link_document_id) <= 1),
    CHECK (link_chart_id IS NULL OR link_kind = 'chart'),
    CHECK (link_dashboard_id IS NULL OR link_kind = 'dashboard'),
    CHECK (link_document_id IS NULL OR link_kind = 'document'),
    UNIQUE (document_id, position)
);

CREATE INDEX document_blocks_link_chart_id_idx ON document_blocks (link_chart_id);
CREATE INDEX document_blocks_link_dashboard_id_idx ON document_blocks (link_dashboard_id);
CREATE INDEX document_blocks_link_document_id_idx ON document_blocks (link_document_id);

-- A chart that belongs to one document, in one of its rows. It's a copy, never
-- a link to a saved chart. fixed_values are values for its filters that
-- someone chose, never data read from a customer's database.
CREATE TABLE document_charts (
    id            uuid PRIMARY KEY,
    document_id   uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    block_id      uuid NOT NULL REFERENCES document_blocks (id) ON DELETE CASCADE,
    -- 0 on the left, or alone; 1 on the right.
    slot          smallint NOT NULL CHECK (slot IN (0, 1)),
    title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
    description   text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    caption       text NOT NULL DEFAULT '' CHECK (length(caption) <= 1000),
    -- A chart outlives its connection, and asks for another.
    connection_id uuid REFERENCES connections (id) ON DELETE SET NULL,
    sql           text NOT NULL,
    config        jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
    filters       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(filters) = 'array'),
    fixed_values  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(fixed_values) = 'array'),
    UNIQUE (block_id, slot)
);

CREATE INDEX document_charts_document_id_idx ON document_charts (document_id);
CREATE INDEX document_charts_connection_id_idx ON document_charts (connection_id);

-- A document grant gives a user or a group a level on one document, and so on
-- the charts in it: 1 Viewer or 2 Editor, as for dashboards.
CREATE TABLE document_grants (
    document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    user_id     uuid REFERENCES users (id) ON DELETE CASCADE,
    group_id    uuid REFERENCES groups (id) ON DELETE CASCADE,
    level       smallint NOT NULL CHECK (level BETWEEN 1 AND 2),
    granted_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CHECK ((user_id IS NULL) <> (group_id IS NULL))
);

CREATE UNIQUE INDEX document_grants_user_idx ON document_grants (document_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX document_grants_group_idx ON document_grants (document_id, group_id) WHERE group_id IS NOT NULL;
CREATE INDEX document_grants_user_id_idx ON document_grants (user_id);
CREATE INDEX document_grants_group_id_idx ON document_grants (group_id);
CREATE INDEX document_grants_granted_by_idx ON document_grants (granted_by);

-- Documents can be bookmarked and are kept among what each user opened last.
ALTER TABLE bookmarks ADD COLUMN document_id uuid REFERENCES documents (id) ON DELETE CASCADE;
ALTER TABLE bookmarks DROP CONSTRAINT bookmarks_check;
ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_check CHECK (num_nonnulls(chart_id, dashboard_id, folder_id, document_id) = 1);
CREATE UNIQUE INDEX bookmarks_document_idx ON bookmarks (user_id, document_id) WHERE document_id IS NOT NULL;
CREATE INDEX bookmarks_document_id_idx ON bookmarks (document_id);

ALTER TABLE recently_opened ADD COLUMN document_id uuid REFERENCES documents (id) ON DELETE CASCADE;
ALTER TABLE recently_opened DROP CONSTRAINT recently_opened_check;
ALTER TABLE recently_opened ADD CONSTRAINT recently_opened_check CHECK (num_nonnulls(chart_id, dashboard_id, document_id) = 1);
CREATE UNIQUE INDEX recently_opened_document_idx ON recently_opened (user_id, document_id) WHERE document_id IS NOT NULL;
CREATE INDEX recently_opened_document_id_idx ON recently_opened (document_id);

-- +goose Down
DELETE FROM recently_opened WHERE document_id IS NOT NULL;
ALTER TABLE recently_opened DROP CONSTRAINT recently_opened_check;
ALTER TABLE recently_opened DROP COLUMN document_id;
ALTER TABLE recently_opened ADD CONSTRAINT recently_opened_check CHECK (num_nonnulls(chart_id, dashboard_id) = 1);
DELETE FROM bookmarks WHERE document_id IS NOT NULL;
ALTER TABLE bookmarks DROP CONSTRAINT bookmarks_check;
ALTER TABLE bookmarks DROP COLUMN document_id;
ALTER TABLE bookmarks ADD CONSTRAINT bookmarks_check CHECK (num_nonnulls(chart_id, dashboard_id, folder_id) = 1);
DROP TABLE document_grants;
DROP TABLE document_charts;
DROP TABLE document_blocks;
DROP TABLE documents;
