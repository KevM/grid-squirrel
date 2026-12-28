-- Migration: single_home_admin_claim
-- Created at: 2026-12-28T03:07:26.657Z

BEGIN;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SET LOCAL lock_timeout='3s';

-- Freeze only the original, unambiguous memberships. No grants or offers on
-- deployment. A replacement membership never inherits the original eligibility.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public."HomeMembership"'::regclass
                   AND attname='legacy_claim_candidate' AND NOT attisdropped) THEN
        ALTER TABLE public."HomeMembership"
            ADD COLUMN legacy_claim_candidate boolean NOT NULL DEFAULT false,
            ADD COLUMN admin_offer_key text,
            ADD COLUMN admin_offer_id uuid UNIQUE,
            ADD COLUMN admin_offer_until timestamptz;
        UPDATE "HomeMembership" m SET legacy_claim_candidate=true
        FROM home_admin_review v JOIN "Site" s ON s.id=v.site_id
        WHERE v.home_id=m.home_id AND v.account_id=m.account_id AND v.disposition='review_single'
            AND v.fingerprint IS NOT NULL AND s.created_by_user_id IS NULL AND m.basis='tesla'
            AND m.admin_request_id IS NULL;
    END IF;
END $$;

-- The owner stages a reviewed form key only after independent verification.
-- Bind consent to this particular offer, separately from the ordinary review form.
CREATE OR REPLACE VIEW public.home_admin_offer WITH (security_invoker=true) AS
SELECT r.home_id,r.account_id,r.site_id,r.session_version,r.fingerprint,m.admin_offer_id,
    encode(sha256(convert_to(jsonb_build_array('claim',r.form_key,m.admin_offer_id)::text,'UTF8')),'hex') AS claim_key
FROM home_admin_request_status r
JOIN "HomeMembership" m USING(home_id,account_id)
JOIN home_admin_review v USING(home_id,account_id,site_id)
JOIN "Site" s ON s.id=r.site_id
WHERE r.status='available' AND r.request_id IS NULL AND v.disposition='review_single'
    AND s.created_by_user_id IS NULL AND m.legacy_claim_candidate AND m.basis='tesla'
    AND m.admin_offer_id IS NOT NULL AND m.admin_offer_key=r.form_key
    AND m.admin_offer_until>clock_timestamp();

CREATE OR REPLACE FUNCTION public.claim_home_admin(system_id text,actor text,version integer,expected_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp SET row_security=off SET lock_timeout='3s' AS $$
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
    -- Same lock order as recover_home_admin. Re-read after waiting for writers.
    LOCK TABLE "User","Site","UtilityService","SiteMember","SystemConnection",
        "HomeMembershipRemoval","ArchiveErasure" IN SHARE MODE;
    LOCK TABLE "HomeMembership" IN SHARE ROW EXCLUSIVE MODE;
    UPDATE "HomeMembership" m SET admin_request_id=o.admin_offer_id,
        admin_requested_at=clock_timestamp(),admin_request_review=o.fingerprint,
        recovery_case_id=o.admin_offer_id,role='admin',basis='explicit',verified_until=NULL,
        admin_offer_key=NULL,admin_offer_until=NULL,admin_offer_id=NULL,legacy_claim_candidate=false
    FROM home_admin_offer o
    WHERE o.site_id=system_id AND o.account_id=actor AND o.session_version=version
        AND o.claim_key=expected_key AND m.home_id=o.home_id AND m.account_id=o.account_id;
    RETURN FOUND;
END $$;
REVOKE ALL ON public.home_admin_offer FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.claim_home_admin(text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
