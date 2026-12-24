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
ALTER TABLE "SupportAccessGrant" ADD COLUMN IF NOT EXISTS end_attempted_at timestamptz;
CREATE INDEX IF NOT EXISTS support_access_customer ON "SupportAccessGrant"(site_id, customer_id);
CREATE INDEX IF NOT EXISTS support_access_admin ON "SupportAccessGrant"(admin_id);
ALTER TABLE "SupportAccessGrant" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "SupportAccessGrant" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "SupportAccessGrant" TO service_role;

-- Cascades can remove the grant before the reconciliation job can see it.
CREATE OR REPLACE FUNCTION close_deleted_support_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    UPDATE public."SupportAccessAudit"
       SET ended_at = LEAST(OLD.revoked_at, OLD.expires_at, clock_timestamp())
     WHERE grant_id = OLD.id::text AND ended_at IS NULL;
    RETURN OLD;
END;
$$;
CREATE OR REPLACE TRIGGER close_deleted_support_grant
AFTER DELETE ON "SupportAccessGrant"
FOR EACH ROW EXECUTE FUNCTION close_deleted_support_grant();
