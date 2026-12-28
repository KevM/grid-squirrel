-- Migration: harden_home_admin_claim_locks
-- Created at: 2026-12-28T10:17:00.000Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Serialize preapproved Home admin claims with concurrent SiteMember suspensions,
-- verified joins, account deletions and ArchiveErasure updates/inserts in strict
-- lock order: User -> Site -> SiteMember -> Home -> ArchiveErasure (SHARE) ->
-- HomeMembership (ROW EXCLUSIVE + row FOR UPDATE).
CREATE OR REPLACE FUNCTION public.claim_home_admin(system_id text,actor text,version integer,expected_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
DECLARE
    target_home uuid;
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
    SELECT u.home_id INTO target_home
    FROM public."Site" s
    JOIN public."UtilityService" u ON u.id=s.utility_service_id
    JOIN public."HomeMembership" m ON m.home_id=u.home_id AND m.account_id=actor
    JOIN public."User" a ON a.id=actor
    WHERE s.id=system_id AND s.created_by_user_id IS NULL
      AND m.role='member' AND m.basis='tesla' AND m.legacy_claim_candidate
      AND m.admin_request_id IS NULL AND m.admin_requested_at IS NULL
      AND m.admin_declined_at IS NULL AND m.suspended_at IS NULL
      AND m.admin_offer_id IS NOT NULL AND m.admin_offer_until>clock_timestamp()
      AND a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
      AND a.session_version=version
      AND nullif(a.refresh_token,'') IS NOT NULL
      AND a.auth_status IS DISTINCT FROM 'revoked'
      AND a.tesla_refresh_state IS DISTINCT FROM 'reconnect_required';
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM FROM public."User" WHERE id=actor FOR NO KEY UPDATE;
    PERFORM FROM public."Site" s JOIN public."UtilityService" u ON u.id=s.utility_service_id
        WHERE u.home_id=target_home ORDER BY s.id FOR NO KEY UPDATE OF s;
    PERFORM FROM public."SiteMember" m JOIN public."Site" s ON s.id=m.site_id
        JOIN public."UtilityService" u ON u.id=s.utility_service_id
        WHERE u.home_id=target_home ORDER BY m.site_id, m.user_id FOR SHARE OF m;
    PERFORM FROM public."Home" WHERE id=target_home FOR UPDATE;
    LOCK TABLE public."ArchiveErasure" IN SHARE MODE;
    LOCK TABLE public."HomeMembership" IN ROW EXCLUSIVE MODE;
    PERFORM FROM public."HomeMembership" WHERE home_id=target_home ORDER BY account_id FOR UPDATE;

    WITH offer AS (
        SELECT v.home_id,v.account_id,v.fingerprint,m.admin_offer_id,
            encode(sha256(convert_to(jsonb_build_array('claim',
                encode(sha256(convert_to(jsonb_build_array('form',v.home_id,v.account_id,
                    v.fingerprint,m.admin_request_id,a.session_version)::text,'UTF8')),'hex'),
                m.admin_offer_id)::text,'UTF8')),'hex') AS claim_key,
            encode(sha256(convert_to(jsonb_build_array('form',v.home_id,v.account_id,
                v.fingerprint,m.admin_request_id,a.session_version)::text,'UTF8')),'hex') AS form_key
        FROM public.home_admin_review_for_site(system_id) v
        JOIN public."HomeMembership" m USING(home_id,account_id)
        JOIN public."Site" s ON s.id=v.site_id
        JOIN public."User" a ON a.id=v.account_id
        WHERE v.home_id=target_home AND v.site_id=system_id AND v.account_id=actor
          AND v.disposition='review_single' AND v.fingerprint IS NOT NULL
          AND s.created_by_user_id IS NULL
          AND m.role='member' AND m.basis='tesla' AND m.legacy_claim_candidate
          AND m.admin_request_id IS NULL AND m.admin_requested_at IS NULL
          AND m.admin_declined_at IS NULL AND m.suspended_at IS NULL
          AND m.admin_offer_id IS NOT NULL AND m.admin_offer_until>clock_timestamp()
          AND a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
          AND a.session_version=version
    )
    UPDATE public."HomeMembership" m SET admin_request_id=o.admin_offer_id,
        admin_requested_at=clock_timestamp(),admin_request_review=o.fingerprint,
        recovery_case_id=o.admin_offer_id,role='admin',basis='explicit',verified_until=NULL,
        admin_offer_key=NULL,admin_offer_until=NULL,admin_offer_id=NULL,legacy_claim_candidate=false
    FROM offer o
    WHERE m.home_id=o.home_id AND m.account_id=o.account_id
      AND m.admin_offer_key=o.form_key AND o.claim_key=expected_key;
    RETURN FOUND;
END $$;

-- Serialize self-service Home admin claims using the same strict lock order.
CREATE OR REPLACE FUNCTION public.accept_home_admin(system_id text,actor text,version integer,expected_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
DECLARE
    target_home uuid;
    decision uuid := gen_random_uuid();
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
    SELECT u.home_id INTO target_home
    FROM public."Site" s
    JOIN public."UtilityService" u ON u.id=s.utility_service_id
    JOIN public."HomeMembership" m ON m.home_id=u.home_id AND m.account_id=actor
    JOIN public."User" a ON a.id=actor
    WHERE s.id=system_id AND s.created_by_user_id IS NULL
      AND m.role='member' AND m.basis='tesla' AND m.legacy_claim_candidate
      AND m.admin_request_id IS NULL AND m.admin_requested_at IS NULL
      AND m.admin_declined_at IS NULL AND m.suspended_at IS NULL
      AND m.admin_offer_id IS NULL AND m.recovery_case_id IS NULL
      AND a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
      AND a.session_version=version
      AND a.auth_status='active' AND a.tesla_refresh_state='ready';
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM FROM public."User" WHERE id=actor FOR NO KEY UPDATE;
    PERFORM FROM public."Site" s JOIN public."UtilityService" u ON u.id=s.utility_service_id
        WHERE u.home_id=target_home ORDER BY s.id FOR NO KEY UPDATE OF s;
    PERFORM FROM public."SiteMember" m JOIN public."Site" s ON s.id=m.site_id
        JOIN public."UtilityService" u ON u.id=s.utility_service_id
        WHERE u.home_id=target_home ORDER BY m.site_id, m.user_id FOR SHARE OF m;
    PERFORM FROM public."Home" WHERE id=target_home FOR UPDATE;
    LOCK TABLE public."ArchiveErasure" IN SHARE MODE;
    LOCK TABLE public."HomeMembership" IN ROW EXCLUSIVE MODE;
    PERFORM FROM public."HomeMembership" WHERE home_id=target_home ORDER BY account_id FOR UPDATE;

    WITH candidate AS (
        SELECT v.home_id,v.account_id,v.fingerprint,
            encode(sha256(convert_to(jsonb_build_array('self-service',
                encode(sha256(convert_to(jsonb_build_array('form',v.home_id,v.account_id,
                    v.fingerprint,m.admin_request_id,a.session_version)::text,'UTF8')),'hex'),
                v.site_id)::text,'UTF8')),'hex') AS claim_key
        FROM public.home_admin_review_for_site(system_id) v
        JOIN public."HomeMembership" m USING(home_id,account_id)
        JOIN public."Site" s ON s.id=v.site_id
        JOIN public."User" a ON a.id=v.account_id
        WHERE v.home_id=target_home AND v.site_id=system_id AND v.account_id=actor
          AND v.disposition='review_single' AND v.fingerprint IS NOT NULL
          AND s.created_by_user_id IS NULL
          AND m.role='member' AND m.basis='tesla' AND m.legacy_claim_candidate
          AND m.admin_request_id IS NULL AND m.admin_requested_at IS NULL
          AND m.admin_declined_at IS NULL AND m.suspended_at IS NULL
          AND m.admin_offer_id IS NULL AND m.recovery_case_id IS NULL
          AND a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
          AND a.session_version=version
          AND a.auth_status='active' AND a.tesla_refresh_state='ready'
    )
    UPDATE public."HomeMembership" m SET admin_request_id=decision,
        admin_requested_at=clock_timestamp(),admin_request_review=o.fingerprint,
        recovery_case_id=decision,role='admin',basis='explicit',verified_until=NULL,
        legacy_claim_candidate=false
    FROM candidate o
    WHERE m.home_id=o.home_id AND m.account_id=o.account_id AND o.claim_key=expected_key;
    RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION public.claim_home_admin(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.accept_home_admin(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
