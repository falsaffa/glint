-- +goose Up
-- Images in documents. Each is one object in the organization's image bucket,
-- named images/<id>, and this row is all Glint knows of it: never the image
-- itself. See docs/specs/20261225120216-documents.md.
--
-- An image is uploaded to a document, and shows in one of its rows once the
-- document is saved with it. Until then block_id is null. marked_at says it's
-- to be deleted from the bucket, which a background job does, deleting the
-- row after. A row stays while its object might still be in the bucket, so
-- none is forgotten there: deleting a document unlinks its images and marks
-- them, rather than deleting their rows.
CREATE TABLE document_images (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Null once its document is deleted, or while a copy waits for the document it goes in.
    document_id  uuid REFERENCES documents(id) ON DELETE SET NULL,
    block_id     uuid REFERENCES document_blocks(id) ON DELETE SET NULL,
    -- Meaningful only with a block_id.
    slot         smallint CHECK (slot IN (0, 1)),
    -- Null until the upload has arrived and been checked.
    content_type text CHECK (content_type IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp')),
    width        integer CHECK (width > 0),
    height       integer CHECK (height > 0),
    size         bigint CHECK (size > 0),
    has_location boolean NOT NULL DEFAULT false,
    -- What the file was called, to tell whether its description is still its name.
    file_name    text NOT NULL DEFAULT '' CHECK (length(file_name) <= 1000),
    description  text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    caption      text NOT NULL DEFAULT '' CHECK (length(caption) <= 1000),
    uploaded_by  uuid REFERENCES users(id) ON DELETE SET NULL,
    uploaded_at  timestamptz NOT NULL DEFAULT now(),
    marked_at    timestamptz,
    CHECK (block_id IS NULL OR (content_type IS NOT NULL AND marked_at IS NULL AND document_id IS NOT NULL)),
    CHECK ((content_type IS NULL) = (width IS NULL) AND (width IS NULL) = (height IS NULL) AND (height IS NULL) = (size IS NULL))
);
CREATE UNIQUE INDEX document_images_block_slot ON document_images (block_id, slot) WHERE block_id IS NOT NULL;
CREATE INDEX document_images_document ON document_images (document_id);
-- For the job that deletes them.
CREATE INDEX document_images_marked ON document_images (marked_at) WHERE marked_at IS NOT NULL;

-- However a document goes, with its folder too, its images are marked, so
-- the job deletes them from the bucket.
-- +goose StatementBegin
CREATE FUNCTION mark_document_images() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE document_images SET marked_at = coalesce(marked_at, now()), block_id = NULL, slot = NULL
    WHERE document_id = OLD.id;
    RETURN OLD;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER documents_mark_images BEFORE DELETE ON documents
    FOR EACH ROW EXECUTE FUNCTION mark_document_images();

-- An image alone in its row can take the row's whole width.
ALTER TABLE document_blocks ADD COLUMN wide boolean NOT NULL DEFAULT false;
ALTER TABLE document_blocks ADD CONSTRAINT document_blocks_wide_kind_check CHECK (kind = 'row' OR NOT wide);

-- How images travel, chosen in Settings › Content: between the browser and
-- the bucket, or through Glint.
ALTER TABLE settings ADD COLUMN images_through_glint boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE settings DROP COLUMN images_through_glint;
ALTER TABLE document_blocks DROP COLUMN wide;
DROP TRIGGER documents_mark_images ON documents;
DROP FUNCTION mark_document_images();
DROP TABLE document_images;
