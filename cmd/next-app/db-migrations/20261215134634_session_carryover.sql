-- Migration: session_carryover
-- Created at: 2026-12-15T13:46:34.000Z

-- Single-use codes that carry a signed-in session from the old host to the new host. The
-- code lasts 60 seconds and is consumed by one claim. Only a SHA-256 of the code and of the
-- browser nonce are stored, never the raw values. Rows are short-lived auth state, not account data.
CREATE TABLE IF NOT EXISTS "SessionCarryover" (
    code_hash text PRIMARY KEY,
    nonce_hash text NOT NULL,
    user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
    session_version integer NOT NULL,
    next_path text NOT NULL CHECK (char_length(next_path) <= 3072),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);

CREATE INDEX IF NOT EXISTS "SessionCarryover_expires_at_idx" ON "SessionCarryover" (expires_at);

ALTER TABLE "SessionCarryover" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SessionCarryover" FROM PUBLIC;
REVOKE ALL ON "SessionCarryover" FROM anon;
REVOKE ALL ON "SessionCarryover" FROM authenticated;
GRANT ALL ON "SessionCarryover" TO service_role;
