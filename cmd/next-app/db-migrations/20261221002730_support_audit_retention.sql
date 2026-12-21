-- Migration: support_audit_retention
-- Created at: 2026-12-21T00:27:30.535Z

BEGIN;

-- Validate existing links too. Stop rollout on historical orphans rather than
-- inventing a deletion date or silently starting another 90 days.
ALTER TABLE "SupportAccessAudit"
    ALTER COLUMN customer_id DROP NOT NULL,
    ALTER COLUMN site_id DROP NOT NULL,
    ALTER COLUMN reason DROP NOT NULL,
    ALTER COLUMN notified DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS preserve_until timestamptz,
    DROP CONSTRAINT IF EXISTS audit_customer,
    DROP CONSTRAINT IF EXISTS audit_site,
    DROP CONSTRAINT IF EXISTS audit_retention;
ALTER TABLE "SupportAccessAudit"
    ADD CONSTRAINT audit_customer FOREIGN KEY (customer_id) REFERENCES "User"(id) ON DELETE SET NULL,
    ADD CONSTRAINT audit_site FOREIGN KEY (site_id) REFERENCES "Site"(id) ON DELETE SET NULL,
    ADD CONSTRAINT audit_retention CHECK (
        (deleted_at IS NULL AND customer_id IS NOT NULL AND site_id IS NOT NULL
            AND reason IS NOT NULL AND notified IS NOT NULL AND preserve_until IS NULL)
        OR (deleted_at IS NOT NULL AND isfinite(deleted_at) AND customer_id IS NULL AND site_id IS NULL
            AND reason IS NULL AND notified IS NULL AND ended_at IS NOT NULL
            AND (preserve_until IS NULL OR isfinite(preserve_until)))
    );
CREATE INDEX IF NOT EXISTS support_audit_site ON "SupportAccessAudit"(site_id);
CREATE INDEX IF NOT EXISTS support_audit_deleted ON "SupportAccessAudit"(deleted_at) WHERE deleted_at IS NOT NULL;

ALTER TABLE "SupportAccessView" DROP CONSTRAINT IF EXISTS "SupportAccessView_grant_id_fkey";
ALTER TABLE "SupportAccessView" ADD CONSTRAINT "SupportAccessView_grant_id_fkey"
    FOREIGN KEY (grant_id) REFERENCES "SupportAccessAudit"(grant_id) ON UPDATE CASCADE ON DELETE CASCADE;

-- Both FK actions run through this trigger, including for former members.
-- The FK checks also fence a late notification attempt racing deletion.
CREATE OR REPLACE FUNCTION public.redact_support_audit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    NEW.deleted_at := clock_timestamp();
    NEW.ended_at := COALESCE(OLD.ended_at, GREATEST(OLD.started_at,
        LEAST(NEW.deleted_at, OLD.started_at + interval '24 hours',
            (SELECT revoked_at FROM public."SupportAccessGrant" WHERE id::text = OLD.grant_id))));
    NEW.customer_id := NULL;
    NEW.site_id := NULL;
    NEW.reason := NULL;
    NEW.notified := NULL;
    -- Never retain arbitrary strings from the category array.
    DELETE FROM public."SupportAccessView" WHERE grant_id = OLD.grant_id
        AND ('history_status' = ANY(categories)) IS NOT TRUE;
    UPDATE public."SupportAccessView" SET categories = ARRAY['history_status']
        WHERE grant_id = OLD.grant_id AND categories <> ARRAY['history_status'];
    NEW.grant_id := gen_random_uuid()::text;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER redact_support_audit
BEFORE UPDATE OF customer_id, site_id ON "SupportAccessAudit"
FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND (NEW.customer_id IS NULL OR NEW.site_id IS NULL))
EXECUTE FUNCTION public.redact_support_audit();

CREATE OR REPLACE FUNCTION public.purge_support_audits() RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
    removed bigint;
BEGIN
    DELETE FROM public."SupportAccessAudit"
    -- Start at 89 elapsed days so the daily run has a day before the 90-day limit.
    WHERE deleted_at <= now() - interval '2136 hours'
      AND (preserve_until IS NULL OR preserve_until <= now());
    GET DIAGNOSTICS removed = ROW_COUNT;
    RETURN removed;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_support_audits() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_support_audits() TO service_role;

COMMIT;
