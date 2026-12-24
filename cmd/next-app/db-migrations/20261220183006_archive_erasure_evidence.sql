-- Migration: archive_erasure_evidence
-- Created at: 2026-12-20T22:33:31.793Z
BEGIN;
-- No cascading FK. Keep locators only while the deletion is outstanding.
CREATE TABLE IF NOT EXISTS "ArchiveErasure" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    site_id text,
    bucket text,
    key_prefix text,
    objects jsonb,
    requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    verify_by timestamptz NOT NULL DEFAULT statement_timestamp() + interval '168 hours',
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    retry_at timestamptz DEFAULT statement_timestamp(),
    escalate_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '15 minutes',
    verified_at timestamptz,
    checked_count integer,
    CHECK (CASE WHEN verified_at IS NULL THEN
        site_id IS NOT NULL AND key_prefix IS NOT NULL AND objects IS NOT NULL AND checked_count IS NULL
      ELSE site_id IS NULL AND bucket IS NULL AND key_prefix IS NULL AND objects IS NULL
        AND checked_count IS NOT NULL AND retry_at IS NULL END)
);
CREATE INDEX IF NOT EXISTS archive_erasure_pending ON "ArchiveErasure" (escalate_at) WHERE verified_at IS NULL;
ALTER TABLE "ArchiveErasure" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ArchiveErasure" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "ArchiveErasure" TO service_role;
COMMIT;
