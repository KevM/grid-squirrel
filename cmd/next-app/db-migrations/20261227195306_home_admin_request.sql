-- Migration: home_admin_request
-- Created at: 2026-12-28T01:53:06.461Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Consent belongs to one membership. Removal deletes it with the membership.
-- Rotate the ID on withdrawal too, so stale browser forms cannot reinstate consent.
ALTER TABLE public."HomeMembership"
    ADD COLUMN IF NOT EXISTS admin_request_id uuid,
    ADD COLUMN IF NOT EXISTS admin_requested_at timestamptz,
    ADD COLUMN IF NOT EXISTS admin_request_review text,
    ADD COLUMN IF NOT EXISTS admin_declined_at timestamptz;

CREATE OR REPLACE VIEW public.home_admin_request_status WITH (security_invoker=true) AS
SELECT v.home_id,v.site_id,v.account_id,v.fingerprint,a.session_version,
    m.admin_request_id AS request_id,m.admin_requested_at AS requested_at,
    encode(sha256(convert_to(jsonb_build_array('form',v.home_id,v.account_id,
        v.fingerprint,m.admin_request_id,a.session_version)::text,'UTF8')),'hex') AS form_key,
    CASE WHEN m.role='admin' THEN 'approved'
         WHEN m.admin_declined_at IS NOT NULL THEN 'declined'
         WHEN m.admin_requested_at IS NULL THEN 'available'
         WHEN v.fingerprint IS NULL THEN 'held'
         WHEN m.admin_request_review=v.fingerprint THEN 'pending'
         ELSE 'stale' END AS status,
    -- Withdrawing the same request stays valid across roster changes. A new
    -- submission rotates the ID and invalidates previously opened forms.
    encode(sha256(convert_to(jsonb_build_array('withdraw',v.home_id,v.site_id,
        v.account_id,m.admin_request_id,a.session_version)::text,'UTF8')),'hex') AS withdraw_key
FROM public.home_admin_review v
JOIN public."HomeMembership" m USING(home_id,account_id)
JOIN public."User" a ON a.id=v.account_id
WHERE a.is_active AND a.email_verified_at IS NOT NULL AND nullif(a.email,'') IS NOT NULL
    AND (v.fingerprint IS NOT NULL OR
         (m.role='member' AND m.admin_requested_at IS NOT NULL AND m.admin_declined_at IS NULL
          AND m.suspended_at IS NULL) OR
         (v.disposition='admin' AND m.admin_declined_at IS NOT NULL AND m.suspended_at IS NULL) OR
         (v.disposition='admin' AND m.role='admin' AND m.recovery_case_id IS NOT NULL
          AND m.suspended_at IS NULL));

-- A browser can record or withdraw consent, never set a role or select a reviewer.
CREATE OR REPLACE FUNCTION public.change_home_admin_request(
    system_id text, actor text, version integer, expected_key text, action text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
BEGIN
    UPDATE "HomeMembership" m SET admin_request_id=gen_random_uuid(),
        admin_requested_at=CASE WHEN action='accept' THEN clock_timestamp() END,
        admin_request_review=CASE WHEN action='accept' THEN r.fingerprint END
    FROM home_admin_request_status r
    WHERE r.site_id=system_id AND r.account_id=actor AND r.session_version=version
      AND m.home_id=r.home_id AND m.account_id=r.account_id AND m.role='member'
      AND m.admin_declined_at IS NULL
      AND m.admin_request_id IS NOT DISTINCT FROM r.request_id
      AND ((action='accept' AND r.form_key=expected_key AND r.fingerprint IS NOT NULL
            AND r.status IN ('available','stale'))
        OR (action='withdraw' AND r.withdraw_key=expected_key AND r.status IN ('pending','stale','held')));
    RETURN FOUND;
END $$;

-- Close only the reviewed request. A decline never changes membership or
-- creates a removal decision. Keep the request ID for support follow-up.
CREATE OR REPLACE FUNCTION public.decline_home_admin_request(
    target_home uuid, target_account text, case_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
BEGIN
    UPDATE "HomeMembership" SET admin_declined_at=clock_timestamp()
    WHERE home_id=target_home AND account_id=target_account AND admin_request_id=case_id
      AND admin_requested_at IS NOT NULL AND admin_declined_at IS NULL AND role='member';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing or closed request' USING ERRCODE='GS015';
    END IF;
END $$;

-- Keep the independent owner check. The reviewed request ID is the case
-- reference, so withdrawal and resubmission invalidate the old approval.
CREATE OR REPLACE FUNCTION public.recover_home_admin(
    target_home uuid, target_account text, reviewed text, case_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' OR case_id IS NULL THEN
        RAISE EXCEPTION 'Expected read committed and a verified case' USING ERRCODE='GS015';
    END IF;
    LOCK TABLE "User","Site","UtilityService","SiteMember","SystemConnection",
        "HomeMembershipRemoval","ArchiveErasure" IN SHARE MODE;
    LOCK TABLE "HomeMembership" IN SHARE ROW EXCLUSIVE MODE;
    UPDATE "HomeMembership" m SET role='admin',basis='explicit',verified_until=NULL,
        recovery_case_id=case_id
    FROM home_admin_request_status v
    WHERE v.status='pending' AND v.request_id=case_id
        AND NOT EXISTS (SELECT FROM "HomeMembership" other
            WHERE other.home_id=target_home AND other.account_id<>target_account
              AND other.admin_requested_at IS NOT NULL AND other.admin_declined_at IS NULL
              AND other.recovery_case_id IS NULL)
        AND m.home_id=target_home AND m.account_id=target_account
        AND v.home_id=m.home_id AND v.account_id=m.account_id AND v.fingerprint=reviewed
        AND m.role='member' AND m.recovery_case_id IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing, blocked or stale Home Admin review' USING ERRCODE='GS015';
    END IF;
END $$;
REVOKE ALL ON FUNCTION public.decline_home_admin_request(uuid,text,uuid)
    FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.change_home_admin_request(text,text,integer,text,text)
    FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON public.home_admin_request_status FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.recover_home_admin(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
