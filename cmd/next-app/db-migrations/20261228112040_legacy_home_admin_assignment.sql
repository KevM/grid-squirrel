-- Migration: legacy_home_admin_assignment
-- Created at: 2026-12-28T17:20:40.375Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Preserve provenance separately from user consent and manual case records.
ALTER TABLE public."HomeMembership"
    ADD COLUMN IF NOT EXISTS legacy_admin_assigned_at timestamptz;

-- Only original sole memberships with current proof. This policy is independent
-- of sign-in email and never applies to a new or replacement membership.
CREATE OR REPLACE VIEW public.legacy_admin_candidates WITH (security_invoker=true) AS
SELECT v.home_id,v.site_id,v.account_id,v.fingerprint,s.tesla_hardware_id
FROM home_admin_review v
JOIN "HomeMembership" m USING(home_id,account_id)
JOIN "Site" s ON s.id=v.site_id
JOIN "User" a ON a.id=v.account_id
WHERE m.legacy_claim_candidate AND m.role='member' AND m.basis='tesla'
    AND v.disposition='review_single' AND v.fingerprint IS NOT NULL
    AND s.created_by_user_id IS NULL AND nullif(btrim(s.tesla_hardware_id),'') IS NOT NULL
    AND s.json->>'battery_count' ~ '^[1-9][0-9]*$'
    AND a.auth_status='active' AND a.tesla_refresh_state='ready'
    AND m.admin_request_id IS NULL AND m.admin_requested_at IS NULL
    AND m.admin_offer_id IS NULL AND m.admin_declined_at IS NULL
    AND m.recovery_case_id IS NULL AND m.legacy_admin_assigned_at IS NULL;

CREATE OR REPLACE VIEW public.legacy_admin_batch WITH (security_invoker=true) AS
SELECT count(*) AS homes, count(DISTINCT account_id) AS accounts,
    encode(sha256(convert_to(jsonb_agg(jsonb_build_array(
        home_id,site_id,account_id,fingerprint,tesla_hardware_id
    ) ORDER BY home_id)::text,'UTF8')),'hex') AS fingerprint
FROM legacy_admin_candidates;

-- The existing page gate still handles sign-in, verified email and site access.
CREATE OR REPLACE VIEW public.legacy_admin_notice WITH (security_invoker=true) AS
SELECT s.id AS site_id,m.account_id,a.session_version
FROM "HomeMembership" m JOIN "User" a ON a.id=m.account_id
JOIN "UtilityService" u USING(home_id)
JOIN "Site" s ON s.utility_service_id=u.id
WHERE m.legacy_admin_assigned_at IS NOT NULL AND m.role='admin' AND m.basis='explicit'
    AND m.suspended_at IS NULL AND a.is_active AND s.legacy_retired_at IS NULL;
REVOKE ALL ON public.legacy_admin_notice FROM PUBLIC,anon,authenticated,service_role;

-- Owner-only maintenance operation. Never called by a page, cron or login.
CREATE OR REPLACE FUNCTION public.assign_legacy_home_admins(reviewed text)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
DECLARE
    batch record;
    changed integer;
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Expected read committed' USING ERRCODE='GS016';
    END IF;
    LOCK TABLE "User","Site","UtilityService","SiteMember","SystemConnection",
        "HomeMembershipRemoval","ArchiveErasure" IN SHARE MODE;
    LOCK TABLE "HomeMembership" IN SHARE ROW EXCLUSIVE MODE;
    SELECT * INTO STRICT batch FROM legacy_admin_batch;
    IF batch.homes=0 OR batch.fingerprint IS DISTINCT FROM reviewed OR reviewed IS NULL THEN
        RAISE EXCEPTION 'Empty or changed legacy admin batch' USING ERRCODE='GS016';
    END IF;
    UPDATE "HomeMembership" m SET role='admin',basis='explicit',verified_until=NULL,
        legacy_admin_assigned_at=statement_timestamp(),legacy_claim_candidate=false
    FROM legacy_admin_candidates c
    WHERE m.home_id=c.home_id AND m.account_id=c.account_id;
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed<>batch.homes THEN
        RAISE EXCEPTION 'Eligibility changed during assignment' USING ERRCODE='GS016';
    END IF;
    RETURN changed;
END $$;
REVOKE ALL ON public.legacy_admin_candidates,public.legacy_admin_batch FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.assign_legacy_home_admins(text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
