-- +goose Up
-- A link card's caption, below the card or the linked chart, as a document
-- chart's is. It's the document's own words, so readers who can't open the
-- item still read it.
ALTER TABLE document_blocks ADD COLUMN link_caption text NOT NULL DEFAULT '' CHECK (length(link_caption) <= 1000);
ALTER TABLE document_blocks ADD CONSTRAINT document_blocks_link_caption_kind_check
    CHECK (link_caption = '' OR kind = 'link');

-- +goose Down
ALTER TABLE document_blocks DROP COLUMN link_caption;
