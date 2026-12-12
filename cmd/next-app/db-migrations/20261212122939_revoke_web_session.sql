-- Individual site_auth logout tombstones, retained through the absolute session cap.
CREATE TABLE IF NOT EXISTS "RevokedWebSession" (
    id text PRIMARY KEY,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS "RevokedWebSession_expires_at_idx" ON "RevokedWebSession" (expires_at);
ALTER TABLE "RevokedWebSession" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "RevokedWebSession" FROM PUBLIC;
REVOKE ALL ON "RevokedWebSession" FROM anon;
REVOKE ALL ON "RevokedWebSession" FROM authenticated;
GRANT ALL ON "RevokedWebSession" TO service_role;
