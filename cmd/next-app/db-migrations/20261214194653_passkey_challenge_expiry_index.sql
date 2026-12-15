-- Migration: passkey_challenge_expiry_index
-- Created at: 2026-12-15T01:46:53.807Z

-- Pruning expired challenges filters on expires_at; without an index every ceremony scans the table.
CREATE INDEX IF NOT EXISTS idx_webauthn_challenge_expires_at ON "WebAuthnChallenge" (expires_at);
