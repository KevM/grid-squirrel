-- Migration: mobile_connect_ticket
-- Created at: 2026-12-15T18:46:28.000Z

-- Single-use tickets that let the signed-in iOS app connect Tesla to its account. The ticket
-- lasts 10 minutes and is consumed by one claim. Only a SHA-256 of the ticket is stored, never
-- the raw value. Rows are short-lived auth state, not account data.
CREATE TABLE IF NOT EXISTS "MobileConnectTicket" (
    ticket_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
    session_version integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz
);

CREATE INDEX IF NOT EXISTS "MobileConnectTicket_expires_at_idx" ON "MobileConnectTicket" (expires_at);

ALTER TABLE "MobileConnectTicket" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "MobileConnectTicket" FROM PUBLIC;
REVOKE ALL ON "MobileConnectTicket" FROM anon;
REVOKE ALL ON "MobileConnectTicket" FROM authenticated;
GRANT ALL ON "MobileConnectTicket" TO service_role;
