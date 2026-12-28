-- Migration: self_service_home_admin
-- Created at: 2026-12-28T04:06:34.119Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Never rebuild the original cohort. A later join must leave the Home on
-- manual review even after that member departs. Routine proof refreshes are
-- ON CONFLICT updates, not inserts.
CREATE OR REPLACE FUNCTION public.retire_single_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    UPDATE public."HomeMembership" SET legacy_claim_candidate=false
    WHERE home_id=NEW.home_id AND legacy_claim_candidate;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.retire_single_claim() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS retire_single_claim ON public."HomeMembership";
CREATE TRIGGER retire_single_claim AFTER INSERT OR UPDATE OF suspended_at,home_id,account_id
    ON public."HomeMembership" FOR EACH ROW EXECUTE FUNCTION public.retire_single_claim();
DROP TRIGGER IF EXISTS retire_single_claim ON public."HomeMembershipRemoval";
CREATE TRIGGER retire_single_claim AFTER INSERT ON public."HomeMembershipRemoval"
    FOR EACH ROW EXECUTE FUNCTION public.retire_single_claim();

-- Account, session, email confirmation, Tesla grant and roster changes
-- invalidate the form. A manual decision or offer always takes precedence.
CREATE OR REPLACE VIEW public.self_service_home_admin WITH (security_invoker=true) AS
SELECT r.home_id,r.site_id,r.account_id,r.session_version,r.fingerprint,
    encode(sha256(convert_to(jsonb_build_array('self-service',r.form_key,r.site_id)::text,'UTF8')),'hex') AS claim_key
FROM home_admin_request_status r
JOIN "HomeMembership" m USING(home_id,account_id)
JOIN home_admin_review v USING(home_id,account_id,site_id)
JOIN "Site" s ON s.id=r.site_id
JOIN "User" a ON a.id=r.account_id
WHERE r.status='available' AND r.request_id IS NULL AND v.disposition='review_single'
    AND s.created_by_user_id IS NULL AND m.legacy_claim_candidate AND m.basis='tesla'
    AND m.admin_offer_id IS NULL AND m.recovery_case_id IS NULL
    AND a.auth_status='active' AND a.tesla_refresh_state='ready';

CREATE OR REPLACE FUNCTION public.accept_home_admin(system_id text,actor text,version integer,expected_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
DECLARE
    decision uuid := gen_random_uuid();
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
    -- Serialize with operator recovery, membership changes and archive holds.
    LOCK TABLE "User","Site","UtilityService","SiteMember","SystemConnection",
        "HomeMembershipRemoval","ArchiveErasure" IN SHARE MODE;
    LOCK TABLE "HomeMembership" IN SHARE ROW EXCLUSIVE MODE;
    UPDATE "HomeMembership" m SET admin_request_id=decision,
        admin_requested_at=clock_timestamp(),admin_request_review=o.fingerprint,
        recovery_case_id=decision,role='admin',basis='explicit',verified_until=NULL,
        legacy_claim_candidate=false
    FROM self_service_home_admin o
    WHERE o.site_id=system_id AND o.account_id=actor AND o.session_version=version
        AND o.claim_key=expected_key AND m.home_id=o.home_id AND m.account_id=o.account_id;
    RETURN FOUND;
END $$;
REVOKE ALL ON public.self_service_home_admin FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.accept_home_admin(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
