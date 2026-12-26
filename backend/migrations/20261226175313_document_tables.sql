-- +goose Up
-- A table between a document's text, kept apart from its Markdown, which can't
-- say that a table has no header row, or a header column, or how each cell
-- lines up. table_content holds the table as Glint writes it:
--
--   {"header_row": true, "header_column": false,
--    "rows": [{"cells": [{"markdown": "Region", "align": "center"}]}]}
--
-- with each cell's align one of "", "left", "center", and "right". See
-- docs/specs/20261225120216-documents.md.
ALTER TABLE document_blocks DROP CONSTRAINT document_blocks_kind_check;
ALTER TABLE document_blocks ADD CONSTRAINT document_blocks_kind_check CHECK (kind IN ('text', 'row', 'link', 'table'));
ALTER TABLE document_blocks ADD COLUMN table_content jsonb CHECK (jsonb_typeof(table_content) = 'object');
ALTER TABLE document_blocks ADD CONSTRAINT document_blocks_table_content_kind_check
    CHECK ((kind = 'table') = (table_content IS NOT NULL));

-- +goose Down
DELETE FROM document_blocks WHERE kind = 'table';
ALTER TABLE document_blocks DROP COLUMN table_content;
ALTER TABLE document_blocks DROP CONSTRAINT document_blocks_kind_check;
ALTER TABLE document_blocks ADD CONSTRAINT document_blocks_kind_check CHECK (kind IN ('text', 'row', 'link'));
