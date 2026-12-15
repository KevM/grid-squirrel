-- Migration: auth_rate_limit
-- Created at: 2026-12-15T01:08:22.300Z

-- Fixed-window request counter for sign-in emails and code checks, shared across
-- app instances. Buckets are `<limit>:<sha256 hex>` so no address or IP is stored.

CREATE TABLE IF NOT EXISTS "AuthRateLimit" (
    bucket text PRIMARY KEY,
    window_start timestamptz NOT NULL,
    count integer NOT NULL
);

ALTER TABLE "AuthRateLimit" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "AuthRateLimit" FROM PUBLIC;
REVOKE ALL ON "AuthRateLimit" FROM anon;
REVOKE ALL ON "AuthRateLimit" FROM authenticated;
GRANT ALL ON "AuthRateLimit" TO service_role;
