-- Migration: user_tesla_email
-- Created at: 2026-12-15T00:58:33.619Z

-- Split the address Tesla gave us from the address a person confirmed.
-- `tesla_email` is what Tesla (or TRMNL, before this change) supplied: a hint
-- used to match legacy Tesla logins and to show a name, never proof of who
-- owns a mailbox. `User.email` becomes the confirmed address only, set by the
-- confirmation flow along with `email_verified_at`.
-- No new table, so no RLS change: "User" keeps its existing policy.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS tesla_email text;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

-- None of today's addresses were confirmed by the user, so every one moves to
-- tesla_email. Idempotent: a second run finds no unconfirmed email left to move.
UPDATE "User"
SET tesla_email = email, email = NULL
WHERE email IS NOT NULL AND email_verified_at IS NULL AND tesla_email IS NULL;

-- One account per Tesla email (idx_user_email_lower stays for confirmed ones).
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_tesla_email_lower
  ON "User" (lower(tesla_email));
