-- Migration: email_sign_in_challenge
-- Created at: 2026-12-15T01:11:07.496Z

-- One emailed sign-in or email-change challenge: a link and a six-digit code for the
-- same address. Only keyed hashes (HMAC-SHA256 with AUTH_SECRET) are stored, never the
-- token or the code. Completing either proof consumes the row.
CREATE TABLE IF NOT EXISTS "EmailChallenge" (
    id uuid PRIMARY KEY,
    purpose text NOT NULL CHECK (purpose IN ('sign_in', 'email_change')),
    email text NOT NULL,
    user_id text NULL REFERENCES "User"(id) ON DELETE CASCADE,
    link_hash text NOT NULL,
    code_hash text NOT NULL,
    failed_attempts int NOT NULL DEFAULT 0,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE "EmailChallenge" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "EmailChallenge" FROM PUBLIC;
REVOKE ALL ON "EmailChallenge" FROM anon;
REVOKE ALL ON "EmailChallenge" FROM authenticated;
GRANT ALL ON "EmailChallenge" TO service_role;
