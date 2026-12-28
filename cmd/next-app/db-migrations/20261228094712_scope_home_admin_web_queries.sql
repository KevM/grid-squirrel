-- Migration: scope_home_admin_web_queries
-- Created at: 2026-12-28T09:47:12.000Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Single-account cutoff check matching legacy_cutoff_eligibility.disposition='candidate'.
-- Short-circuits on the User PK so ordinary active accounts never touch link tables.
CREATE OR REPLACE FUNCTION public.is_legacy_cutoff_candidate(target_account text) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
    eligible boolean;
BEGIN
    IF target_account IS NULL THEN RETURN false; END IF;
    IF NOT EXISTS (
        SELECT FROM public."User" a
        WHERE a.id=target_account AND a.is_active IS TRUE
          AND a.tesla_disconnected_at IS NULL
          AND a.auth_status='revoked'
          AND a.tesla_refresh_state='reconnect_required'
          AND a.auth_lost_at IS NOT NULL AND a.auth_lost_at<=now()
          AND (a.auth_restored_at IS NULL OR a.auth_lost_at>a.auth_restored_at)
    ) THEN
        RETURN false;
    END IF;
    IF EXISTS (SELECT FROM public."HomeMembershipRemoval" r WHERE r.account_id=target_account) THEN
        RETURN false;
    END IF;
    WITH links AS (
        SELECT site_id FROM public."SiteMember" WHERE user_id=target_account
        UNION SELECT energy_system_id FROM public."SystemConnection" WHERE account_id=target_account
        UNION SELECT id FROM public."Site" WHERE user_id=target_account
        UNION SELECT id FROM public."Site" WHERE tesla_connection_user_id=target_account
        UNION SELECT s.id FROM public."HomeMembership" h
              LEFT JOIN (
                  SELECT s.id,u.home_id FROM public."Site" s
                  JOIN public."UtilityService" u ON u.id=s.utility_service_id
              ) s ON s.home_id=h.home_id
              WHERE h.account_id=target_account
    ), facts AS (
        SELECT count(*) AS rows,
            bool_or(h.basis='explicit') AS explicit_member,
            bool_or(h.verified_until>now()) AS current_proof,
            bool_or(m.access_suspended_at IS NOT NULL OR h.suspended_at IS NOT NULL) AS suspended,
            bool_or(m.user_id IS NULL OR h.basis IS DISTINCT FROM 'tesla' OR h.verified_until IS NULL
                OR h.verified_until IS DISTINCT FROM m.last_seen_in_tesla_at + interval '48 hours'
                OR c.commands_denied_at IS DISTINCT FROM m.commands_denied_at
                OR c.resource_id IS DISTINCT FROM m.tesla_energy_site_id
                OR c.access_suspended_at IS DISTINCT FROM m.access_suspended_at
                OR c.last_seen_at IS DISTINCT FROM m.last_seen_in_tesla_at
                OR s.user_id IS DISTINCT FROM target_account
                OR s.tesla_connection_user_id IS DISTINCT FROM target_account) AS inconsistent,
            bool_or(nullif(btrim(s.tesla_hardware_id),'') IS NULL) AS unknown_hardware,
            bool_or(EXISTS (SELECT FROM public."SiteMember" other
                             WHERE other.site_id=s.id AND other.user_id<>target_account)
                 OR EXISTS (SELECT FROM public."HomeMembership" other
                             WHERE other.home_id=u.home_id AND other.account_id<>target_account)
                 OR EXISTS (SELECT FROM public."Site" other
                             WHERE other.id<>s.id AND other.tesla_hardware_id=s.tesla_hardware_id)) AS shared,
            bool_or(EXISTS (SELECT FROM public."BatteryHold" b WHERE b.site_id=s.id
                             AND (b.status='active' OR b.verify_due_at IS NOT NULL))
                 OR EXISTS (SELECT FROM public."BatteryHoldStartClaim" b WHERE b.expires_at>now()
                             AND b.claim_key IN ('site:' || s.id, s.tesla_hardware_id))) AS battery_pending,
            bool_or(EXISTS (SELECT FROM public."ArchiveErasure" e WHERE e.verified_at IS NULL AND (
                e.site_id IN (s.id,m.tesla_energy_site_id)
                OR e.hardware_digest=sha256(convert_to(btrim(s.tesla_hardware_id),'UTF8'))
                OR sha256(convert_to(s.id,'UTF8'))=ANY(e.alias_digests)
                OR sha256(convert_to(m.tesla_energy_site_id,'UTF8'))=ANY(e.alias_digests)))) AS erasure_pending
        FROM links l
        LEFT JOIN public."Site" s ON s.id=l.site_id
        LEFT JOIN public."UtilityService" u ON u.id=s.utility_service_id
        LEFT JOIN public."SiteMember" m ON m.site_id=l.site_id AND m.user_id=target_account
        LEFT JOIN public."SystemConnection" c ON c.energy_system_id=l.site_id AND c.account_id=target_account
        LEFT JOIN public."HomeMembership" h ON h.home_id=u.home_id AND h.account_id=target_account
    )
    SELECT f.rows>0
       AND NOT coalesce(f.explicit_member,false)
       AND NOT coalesce(f.current_proof,false)
       AND NOT coalesce(f.suspended,false)
       AND NOT coalesce(f.battery_pending,false)
       AND NOT coalesce(f.erasure_pending,false)
       AND NOT coalesce(f.shared,false)
       AND NOT coalesce(f.inconsistent,false)
       AND NOT coalesce(f.unknown_hardware,false)
    INTO eligible FROM facts f;
    RETURN coalesce(eligible,false);
END $$;

-- Home-scoped equivalent of public.home_admin_review for a single Energy System.
-- Keeps identical disposition and fingerprint hashes without scanning other Homes.
CREATE OR REPLACE FUNCTION public.home_admin_review_for_site(target_site text)
RETURNS TABLE(home_id uuid, site_id text, account_id text, disposition text, fingerprint text)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
    target_home uuid;
BEGIN
    SELECT u.home_id INTO target_home
    FROM public."Site" s
    JOIN public."UtilityService" u ON u.id=s.utility_service_id
    WHERE s.id=target_site;
    IF NOT FOUND THEN RETURN; END IF;

    RETURN QUERY
    WITH systems AS (
        SELECT s.id AS site_id,u.home_id,s.created_by_user_id,s.tesla_hardware_id,s.legacy_retired_at
        FROM public."UtilityService" u
        JOIN public."Site" s ON s.utility_service_id=u.id
        WHERE u.home_id=target_home
    ), accounts AS (
        SELECT m.site_id,m.user_id AS account_id
        FROM public."SiteMember" m JOIN systems s ON s.site_id=m.site_id
        UNION
        SELECT s.site_id,h.account_id
        FROM systems s JOIN public."HomeMembership" h ON h.home_id=s.home_id
    ), comparison AS (
        SELECT a.site_id,s.home_id,a.account_id,h.role,h.basis,
            (p.is_active IS TRUE AND h.account_id IS NOT NULL AND r.account_id IS NULL
             AND h.suspended_at IS NULL AND m.access_suspended_at IS NULL AND
             (h.basis='explicit' OR (m.user_id IS NOT NULL AND h.verified_until>now()
                AND (p.membership_proof_invalidated_at IS NULL
                     OR m.last_seen_in_tesla_at>p.membership_proof_invalidated_at)
                AND NULLIF(p.refresh_token,'') IS NOT NULL
                AND p.auth_status IS DISTINCT FROM 'revoked'
                AND p.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'))) AS candidate_access
        FROM accounts a
        JOIN systems s ON s.site_id=a.site_id
        JOIN public."User" p ON p.id=a.account_id
        LEFT JOIN public."SiteMember" m ON m.site_id=a.site_id AND m.user_id=a.account_id
        LEFT JOIN public."HomeMembership" h ON h.home_id=s.home_id AND h.account_id=a.account_id
        LEFT JOIN public."HomeMembershipRemoval" r ON r.home_id=s.home_id AND r.account_id=a.account_id
    ), roster AS (
        SELECT s.home_id,s.site_id,s.created_by_user_id,s.tesla_hardware_id,
            s.legacy_retired_at,c.account_id,c.role,c.basis,c.candidate_access,
            a.session_version,a.tesla_credential_generation,a.email_verified_at,h.joined_at,h.verified_until,
            m.tesla_energy_site_id,
            CASE WHEN c.account_id IS NOT NULL THEN public.is_legacy_cutoff_candidate(c.account_id) END AS cutoff,
            h.suspended_at IS NOT NULL OR m.access_suspended_at IS NOT NULL AS suspended,
            EXISTS (SELECT FROM public."ArchiveErasure" x WHERE x.verified_at IS NULL AND (
                x.site_id IN (s.site_id,m.tesla_energy_site_id)
                OR x.hardware_digest=sha256(convert_to(btrim(s.tesla_hardware_id),'UTF8'))
                OR sha256(convert_to(s.site_id,'UTF8'))=ANY(x.alias_digests)
                OR sha256(convert_to(m.tesla_energy_site_id,'UTF8'))=ANY(x.alias_digests))) AS paused
        FROM systems s
        LEFT JOIN comparison c ON c.site_id=s.site_id
        LEFT JOIN public."HomeMembership" h ON h.home_id=s.home_id AND h.account_id=c.account_id
        LEFT JOIN public."SiteMember" m ON m.site_id=s.site_id AND m.user_id=c.account_id
        LEFT JOIN public."User" a ON a.id=c.account_id
    ), homes AS (
        SELECT r.home_id, CASE
            WHEN count(DISTINCT r.site_id)>1 THEN 'hold_grouping'
            WHEN bool_or(r.legacy_retired_at IS NOT NULL) THEN 'retired'
            WHEN bool_or(r.cutoff) THEN 'cutoff_candidate'
            WHEN bool_or(r.paused) THEN 'hold_erasure'
            WHEN bool_or(r.role='admin' AND r.candidate_access) THEN 'admin'
            WHEN bool_or(r.role='admin' OR r.suspended) OR EXISTS (
                SELECT FROM public."HomeMembershipRemoval" rem WHERE rem.home_id=r.home_id) THEN 'hold_decision'
            WHEN count(*) FILTER (WHERE r.candidate_access)=0 THEN 'hold_access'
            WHEN count(*)>1 THEN 'review_shared'
            ELSE 'review_single' END AS disposition,
            jsonb_agg(jsonb_build_array(r.site_id,r.created_by_user_id,r.tesla_hardware_id,r.account_id,
                r.role,r.basis,r.candidate_access,extract(epoch FROM r.joined_at),r.session_version,
                r.tesla_credential_generation,extract(epoch FROM r.email_verified_at),r.tesla_energy_site_id)
                ORDER BY r.account_id COLLATE "C") AS members
        FROM roster r GROUP BY r.home_id
    )
    SELECT r.home_id,r.site_id,r.account_id,h.disposition,
        CASE WHEN h.disposition IN ('review_single','review_shared') AND r.candidate_access
            AND (r.basis='explicit' OR r.verified_until>clock_timestamp()) THEN
            encode(sha256(convert_to(jsonb_build_array(r.home_id,r.account_id,h.members)::text,'UTF8')),'hex')
        END AS fingerprint
    FROM roster r JOIN homes h USING(home_id);
END $$;

-- Single-round-trip web reader for the Home admin card. Ordinary Home admins
-- and ineligible callers return after one PK lookup. A staged operator offer
-- takes precedence over self-service when claims_mode='self-service'.
CREATE OR REPLACE FUNCTION public.read_home_admin_request(
    system_id text, actor text, version integer, claims_mode text
) RETURNS TABLE(status text, key text, withdraw_key text)
LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
    cur record;
    review record;
    req_status text;
    f_key text;
    w_key text;
BEGIN
    SELECT u.home_id,s.created_by_user_id,
        m.role,m.basis,m.suspended_at,m.recovery_case_id,
        m.admin_request_id,m.admin_requested_at,m.admin_request_review,m.admin_declined_at,
        m.legacy_claim_candidate,m.admin_offer_id,m.admin_offer_key,m.admin_offer_until,
        a.session_version,a.auth_status,a.tesla_refresh_state
    INTO cur
    FROM public."Site" s
    JOIN public."UtilityService" u ON u.id=s.utility_service_id
    JOIN public."HomeMembership" m ON m.home_id=u.home_id AND m.account_id=actor
    JOIN public."User" a ON a.id=actor
    WHERE s.id=system_id AND a.is_active AND a.email_verified_at IS NOT NULL
      AND nullif(a.email,'') IS NOT NULL AND a.session_version=version;
    IF NOT FOUND THEN RETURN; END IF;
    IF cur.suspended_at IS NOT NULL THEN RETURN; END IF;
    IF cur.role='admin' AND cur.recovery_case_id IS NULL AND cur.admin_declined_at IS NULL THEN
        RETURN;
    END IF;

    SELECT v.home_id,v.site_id,v.account_id,v.disposition,v.fingerprint INTO review
    FROM public.home_admin_review_for_site(system_id) v
    WHERE v.site_id=system_id AND v.account_id=actor;
    IF NOT FOUND THEN RETURN; END IF;

    IF NOT (
        review.fingerprint IS NOT NULL
        OR (cur.role='member' AND cur.admin_requested_at IS NOT NULL AND cur.admin_declined_at IS NULL)
        OR (review.disposition='admin' AND cur.admin_declined_at IS NOT NULL)
        OR (review.disposition='admin' AND cur.role='admin' AND cur.recovery_case_id IS NOT NULL)
    ) THEN
        RETURN;
    END IF;

    req_status := CASE
        WHEN cur.role='admin' THEN 'approved'
        WHEN cur.admin_declined_at IS NOT NULL THEN 'declined'
        WHEN cur.admin_requested_at IS NULL THEN 'available'
        WHEN review.fingerprint IS NULL THEN 'held'
        WHEN cur.admin_request_review=review.fingerprint THEN 'pending'
        ELSE 'stale'
    END;

    f_key := encode(sha256(convert_to(jsonb_build_array(
        'form',review.home_id,review.account_id,review.fingerprint,cur.admin_request_id,cur.session_version
    )::text,'UTF8')),'hex');
    w_key := encode(sha256(convert_to(jsonb_build_array(
        'withdraw',review.home_id,review.site_id,review.account_id,cur.admin_request_id,cur.session_version
    )::text,'UTF8')),'hex');

    IF claims_mode IN ('on','self-service')
       AND req_status='available' AND cur.admin_request_id IS NULL
       AND review.disposition='review_single' AND cur.created_by_user_id IS NULL
       AND cur.legacy_claim_candidate AND cur.basis='tesla'
       AND cur.admin_offer_id IS NOT NULL AND cur.admin_offer_key=f_key
       AND cur.admin_offer_until>clock_timestamp() THEN
        RETURN QUERY SELECT 'claimable'::text,
            encode(sha256(convert_to(jsonb_build_array('claim',f_key,cur.admin_offer_id)::text,'UTF8')),'hex'),
            ''::text;
        RETURN;
    END IF;

    IF claims_mode='self-service'
       AND req_status='available' AND cur.admin_request_id IS NULL
       AND review.disposition='review_single' AND cur.created_by_user_id IS NULL
       AND cur.legacy_claim_candidate AND cur.basis='tesla'
       AND cur.admin_offer_id IS NULL AND cur.recovery_case_id IS NULL
       AND cur.auth_status='active' AND cur.tesla_refresh_state='ready' THEN
        RETURN QUERY SELECT 'claimable'::text,
            encode(sha256(convert_to(jsonb_build_array('self-service',f_key,review.site_id)::text,'UTF8')),'hex'),
            ''::text;
        RETURN;
    END IF;

    RETURN QUERY SELECT req_status,f_key,w_key;
END $$;

-- Scope browser consent mutations to the single Home instead of scanning all Homes.
CREATE OR REPLACE FUNCTION public.change_home_admin_request(
    system_id text, actor text, version integer, expected_key text, action text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
BEGIN
    IF action NOT IN ('accept','withdraw') THEN RETURN false; END IF;
    IF NOT EXISTS (
        SELECT FROM public."Site" s
        JOIN public."UtilityService" u ON u.id=s.utility_service_id
        JOIN public."HomeMembership" m ON m.home_id=u.home_id AND m.account_id=actor
        JOIN public."User" a ON a.id=actor
        WHERE s.id=system_id AND m.role='member' AND m.admin_declined_at IS NULL AND m.suspended_at IS NULL
          AND a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
          AND a.session_version=version
    ) THEN
        RETURN false;
    END IF;

    WITH scoped AS (
        SELECT v.home_id,v.site_id,v.account_id,v.fingerprint,a.session_version,
            m.admin_request_id AS request_id,
            encode(sha256(convert_to(jsonb_build_array('form',v.home_id,v.account_id,
                v.fingerprint,m.admin_request_id,a.session_version)::text,'UTF8')),'hex') AS form_key,
            CASE WHEN m.role='admin' THEN 'approved'
                 WHEN m.admin_declined_at IS NOT NULL THEN 'declined'
                 WHEN m.admin_requested_at IS NULL THEN 'available'
                 WHEN v.fingerprint IS NULL THEN 'held'
                 WHEN m.admin_request_review=v.fingerprint THEN 'pending'
                 ELSE 'stale' END AS status,
            encode(sha256(convert_to(jsonb_build_array('withdraw',v.home_id,v.site_id,
                v.account_id,m.admin_request_id,a.session_version)::text,'UTF8')),'hex') AS withdraw_key
        FROM public.home_admin_review_for_site(system_id) v
        JOIN public."HomeMembership" m USING(home_id,account_id)
        JOIN public."User" a ON a.id=v.account_id
        WHERE v.site_id=system_id AND v.account_id=actor AND a.session_version=version
          AND a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
          AND (v.fingerprint IS NOT NULL OR
               (m.role='member' AND m.admin_requested_at IS NOT NULL AND m.admin_declined_at IS NULL
                AND m.suspended_at IS NULL))
    )
    UPDATE public."HomeMembership" m SET admin_request_id=gen_random_uuid(),
        admin_requested_at=CASE WHEN action='accept' THEN clock_timestamp() END,
        admin_request_review=CASE WHEN action='accept' THEN r.fingerprint END
    FROM scoped r
    WHERE m.home_id=r.home_id AND m.account_id=r.account_id AND m.role='member'
      AND m.admin_declined_at IS NULL
      AND m.admin_request_id IS NOT DISTINCT FROM r.request_id
      AND ((action='accept' AND r.form_key=expected_key AND r.fingerprint IS NOT NULL
            AND r.status IN ('available','stale'))
        OR (action='withdraw' AND r.withdraw_key=expected_key AND r.status IN ('pending','stale','held')));
    RETURN FOUND;
END $$;

-- Serialize a preapproved claim with row-level locks on the target Home only,
-- keeping lock order consistent with account deletion and membership triggers:
-- User -> Site -> Home -> HomeMembership (ROW EXCLUSIVE + row FOR UPDATE).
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
      AND a.session_version=version;
    IF NOT FOUND THEN RETURN false; END IF;

    PERFORM FROM public."User" WHERE id=actor FOR NO KEY UPDATE;
    PERFORM FROM public."Site" s JOIN public."UtilityService" u ON u.id=s.utility_service_id
        WHERE u.home_id=target_home ORDER BY s.id FOR NO KEY UPDATE OF s;
    PERFORM FROM public."Home" WHERE id=target_home FOR UPDATE;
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

-- Serialize a self-service claim with row-level locks on the target Home only.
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
    PERFORM FROM public."Home" WHERE id=target_home FOR UPDATE;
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

REVOKE ALL ON FUNCTION public.is_legacy_cutoff_candidate(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.home_admin_review_for_site(text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.read_home_admin_request(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.change_home_admin_request(text,text,integer,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.claim_home_admin(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.accept_home_admin(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
