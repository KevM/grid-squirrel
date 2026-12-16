-- Migration: site_creator_provenance
-- Created at: 2026-12-16T17:50:12.678Z

-- Existing connection owners can change on failover. Leave legacy creators unknown.
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS created_by_user_id text
    REFERENCES "User"(id) ON DELETE SET NULL;

COMMENT ON COLUMN "Site".created_by_user_id IS
    'Account that created this Home, when known. Historical evidence only, never an authorization check.';
