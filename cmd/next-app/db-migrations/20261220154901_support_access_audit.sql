-- Migration: support_access_audit
-- Created at: 2026-12-20T21:49:01.332Z

BEGIN;

-- Independent of grant deletion. Only a confirmed notification opens a session.
CREATE TABLE IF NOT EXISTS "SupportAccessAudit" (
    grant_id text PRIMARY KEY,
    site_id text NOT NULL,
    customer_id text NOT NULL,
    admin_id text NOT NULL,
    reason text NOT NULL CHECK (btrim(reason) <> ''),
    started_at timestamptz NOT NULL,
    notified boolean NOT NULL DEFAULT false,
    ended_at timestamptz CHECK (ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS support_access_customer_history
    ON "SupportAccessAudit" (customer_id, started_at DESC);

CREATE TABLE IF NOT EXISTS "SupportAccessView" (
    grant_id text NOT NULL REFERENCES "SupportAccessAudit" (grant_id),
    viewed_at timestamptz NOT NULL,
    categories text[] NOT NULL CHECK (cardinality(categories) > 0)
);
CREATE INDEX IF NOT EXISTS support_access_views ON "SupportAccessView" (grant_id);

ALTER TABLE "SupportAccessAudit" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SupportAccessView" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SupportAccessAudit", "SupportAccessView" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SupportAccessAudit", "SupportAccessView" TO service_role;

COMMIT;
