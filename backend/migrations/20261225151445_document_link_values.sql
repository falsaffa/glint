-- +goose Up
-- A link card to a chart shows the chart, with values for its filters that
-- the document's author chose, as a document chart's fixed_values are. They're
-- values someone chose, never data read from a customer's database.
ALTER TABLE document_blocks ADD COLUMN link_fixed_values jsonb CHECK (jsonb_typeof(link_fixed_values) = 'array');
ALTER TABLE document_blocks ADD CONSTRAINT document_blocks_link_fixed_values_kind_check
    CHECK (link_fixed_values IS NULL OR link_kind = 'chart');

-- +goose Down
ALTER TABLE document_blocks DROP COLUMN link_fixed_values;
