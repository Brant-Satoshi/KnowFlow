-- ADR-017: an answer's UI parts (text, Display Tool results, data-citations)
-- in streamed order. NULL for older rows, which the client still rebuilds
-- from content + retrieved_chunks. No backfill: older answers have no components.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS ui_parts jsonb;
