-- Public knowledge bases (phase 1): visibility flag, publish timestamp, clone lineage.
-- Numbered 019: 016 and 018 are taken by migrations on unmerged branches.

ALTER TABLE knowledge_bases
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private',
  ADD COLUMN IF NOT EXISTS published_at timestamptz,
  ADD COLUMN IF NOT EXISTS cloned_from_knowledge_base_id uuid REFERENCES knowledge_bases(id) ON DELETE SET NULL;

DO $$ BEGIN
  ALTER TABLE knowledge_bases
    ADD CONSTRAINT kb_visibility_check CHECK (visibility IN ('private', 'public'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE knowledge_bases
    ADD CONSTRAINT kb_published_at_check CHECK ((visibility = 'public') = (published_at IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The public catalog lists newest-first; partial index keeps that cheap no matter
-- how many private KBs exist.
CREATE INDEX IF NOT EXISTS kb_public_published_idx
  ON knowledge_bases (published_at DESC)
  WHERE visibility = 'public';
