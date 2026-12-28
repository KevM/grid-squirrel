-- Migration: home_admin_recovery
-- Created at: 2026-12-27T23:33:14.294Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Only the opaque reference belongs here. Evidence and acceptance stay in the
-- restricted case record. The reference disappears with the membership.
ALTER TABLE public."HomeMembership" ADD COLUMN IF NOT EXISTS recovery_case_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS home_recovery_case ON public."HomeMembership"(recovery_case_id)
    WHERE recovery_case_id IS NOT NULL;

-- One system per Home during the transition. Explicit Admins need no Tesla
-- connection. A dormant Admin is a hold, never a vacancy.
CREATE OR REPLACE VIEW public.home_admin_review WITH (security_invoker=true) AS
WITH roster AS (
    SELECT u.home_id,s.id AS site_id,s.created_by_user_id,s.tesla_hardware_id,
        s.legacy_retired_at,c.account_id,c.role,c.basis,c.candidate_access,
        a.session_version,a.tesla_credential_generation,a.email_verified_at,h.joined_at,h.verified_until,
        m.tesla_energy_site_id, e.disposition='candidate' AS cutoff,
        h.suspended_at IS NOT NULL OR m.access_suspended_at IS NOT NULL AS suspended,
        EXISTS (SELECT FROM "ArchiveErasure" x WHERE x.verified_at IS NULL AND (
            x.site_id IN (s.id,m.tesla_energy_site_id)
            OR x.hardware_digest=sha256(convert_to(btrim(s.tesla_hardware_id),'UTF8'))
            OR sha256(convert_to(s.id,'UTF8'))=ANY(x.alias_digests)
            OR sha256(convert_to(m.tesla_energy_site_id,'UTF8'))=ANY(x.alias_digests))) AS paused
    FROM "Site" s JOIN "UtilityService" u ON u.id=s.utility_service_id
    LEFT JOIN home_membership_comparison c ON c.site_id=s.id
    LEFT JOIN "HomeMembership" h ON h.home_id=u.home_id AND h.account_id=c.account_id
    LEFT JOIN "SiteMember" m ON m.site_id=s.id AND m.user_id=c.account_id
    LEFT JOIN "User" a ON a.id=c.account_id
    LEFT JOIN legacy_cutoff_eligibility e ON e.account_id=c.account_id
), homes AS (
    SELECT home_id, CASE
        WHEN count(DISTINCT site_id)>1 THEN 'hold_grouping'
        WHEN bool_or(legacy_retired_at IS NOT NULL) THEN 'retired'
        WHEN bool_or(cutoff) THEN 'cutoff_candidate'
        WHEN bool_or(paused) THEN 'hold_erasure'
        WHEN bool_or(role='admin' AND candidate_access) THEN 'admin'
        WHEN bool_or(role='admin' OR suspended) OR EXISTS (
            SELECT FROM "HomeMembershipRemoval" r WHERE r.home_id=roster.home_id) THEN 'hold_decision'
        WHEN count(*) FILTER (WHERE candidate_access)=0 THEN 'hold_access'
        WHEN count(*)>1 THEN 'review_shared'
        ELSE 'review_single' END AS disposition,
        jsonb_agg(jsonb_build_array(site_id,created_by_user_id,tesla_hardware_id,account_id,
            role,basis,candidate_access,extract(epoch FROM joined_at),session_version,
            tesla_credential_generation,extract(epoch FROM email_verified_at),tesla_energy_site_id) ORDER BY account_id COLLATE "C") AS members
    FROM roster GROUP BY home_id
)
SELECT r.home_id,r.site_id,r.account_id,h.disposition,
    CASE WHEN h.disposition IN ('review_single','review_shared') AND r.candidate_access
        AND (r.basis='explicit' OR r.verified_until>clock_timestamp()) THEN
        encode(sha256(convert_to(jsonb_build_array(r.home_id,r.account_id,h.members)::text,'UTF8')),'hex')
    END AS fingerprint
FROM roster r JOIN homes h USING(home_id);

-- Owner only, after independent verification of authority and acceptance.
-- Serialize the short decision with membership changes, cutoff and erasure.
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
    FROM home_admin_review v WHERE m.home_id=target_home AND m.account_id=target_account
        AND v.home_id=m.home_id AND v.account_id=m.account_id AND v.fingerprint=reviewed
        AND m.role='member' AND m.recovery_case_id IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Missing, blocked or stale Home Admin review' USING ERRCODE='GS015';
    END IF;
END $$;
REVOKE ALL ON public.home_admin_review FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.recover_home_admin(uuid,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
