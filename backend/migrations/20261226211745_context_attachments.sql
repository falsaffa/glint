-- +goose Up
-- Charts, dashboards, and documents that show what an entry means. They're copies, with no
-- link to what they were copied from. See
-- docs/specs/20261226211745-context-attachments.md.
CREATE TABLE context_attachments (
    entry_id       uuid NOT NULL REFERENCES context_entries (id) ON DELETE CASCADE,
    position       integer NOT NULL,
    -- Stays the same from one version of the entry to the next.
    id             uuid NOT NULL,
    kind           text NOT NULL CHECK (kind IN ('chart', 'dashboard', 'document')),
    name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    description    text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    -- The titles of a dashboard's or a document's charts.
    titles         text[] NOT NULL DEFAULT '{}',
    -- Those its charts are on, some of which may have been deleted since.
    connection_ids text[] NOT NULL DEFAULT '{}',
    -- Differs when the content does.
    fingerprint    text NOT NULL,
    -- Its charts, and the rest of a dashboard or a document.
    content        jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
    PRIMARY KEY (entry_id, id)
);

-- To find the charts that use a connection.
CREATE INDEX context_attachments_connection_ids_idx ON context_attachments USING gin (connection_ids);

-- Which of the images in document_images are in an entry's copy of a document,
-- in any version of the entry, or in what a suggestion would attach. An image
-- never changes, so several can have the same one. It's in no document, and
-- stays in the bucket for as long as anything here has it.
CREATE TABLE context_images (
    image_id      uuid NOT NULL REFERENCES document_images (id),
    entry_id      uuid REFERENCES context_entries (id) ON DELETE CASCADE,
    suggestion_id uuid REFERENCES context_suggestions (id) ON DELETE CASCADE,
    CHECK (num_nonnulls(entry_id, suggestion_id) = 1),
    UNIQUE NULLS NOT DISTINCT (image_id, entry_id, suggestion_id)
);
CREATE INDEX context_images_entry_idx ON context_images (entry_id);
CREATE INDEX context_images_suggestion_idx ON context_images (suggestion_id);

-- +goose Down
DROP TABLE context_images;
DROP TABLE context_attachments;
