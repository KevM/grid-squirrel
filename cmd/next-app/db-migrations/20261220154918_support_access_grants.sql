-- A pending grant cannot authorize a read until its start audit succeeds.
CREATE TABLE IF NOT EXISTS "SupportAccessGrant" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    site_id text NOT NULL,
    customer_id text NOT NULL,
    admin_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
    started boolean NOT NULL DEFAULT false,
    revoked_at timestamptz,
    end_recorded boolean NOT NULL DEFAULT false,
    FOREIGN KEY (site_id, customer_id) REFERENCES "SiteMember"(site_id, user_id) ON DELETE CASCADE,
    CHECK (customer_id <> admin_id),
    CHECK (expires_at = created_at + interval '24 hours')
);
CREATE INDEX IF NOT EXISTS support_access_customer ON "SupportAccessGrant"(site_id, customer_id);
CREATE INDEX IF NOT EXISTS support_access_admin ON "SupportAccessGrant"(admin_id);
ALTER TABLE "SupportAccessGrant" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SupportAccessGrant" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SupportAccessGrant" TO service_role;
