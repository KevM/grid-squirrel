-- Migration: passkey_challenge_expiry_index
-- Created at: 2026-12-15T01:46:53.807Z

-- TODO: If this migration creates a new table, you MUST enable Row Level Security (RLS)!
-- ALTER TABLE "MyNewTable" ENABLE ROW LEVEL SECURITY;
-- REVOKE ALL ON "MyNewTable" FROM PUBLIC;
-- REVOKE ALL ON "MyNewTable" FROM anon;
-- REVOKE ALL ON "MyNewTable" FROM authenticated;
-- GRANT ALL ON "MyNewTable" TO service_role;
--
-- If using serial/sequence:
-- GRANT ALL ON SEQUENCE "MyNewTable_id_seq" TO service_role;

-- Pruning expired challenges filters on expires_at; without an index every ceremony scans the table.
CREATE INDEX IF NOT EXISTS idx_webauthn_challenge_expires_at ON "WebAuthnChallenge" (expires_at);
