-- Migration: home_membership
-- Created at: 2026-12-26T16:44:51.693Z
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public."HomeMembership" (
    home_id uuid NOT NULL REFERENCES public."Home"(id) ON DELETE CASCADE,
    account_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE,
    PRIMARY KEY (home_id, account_id),
    role text NOT NULL CHECK (role IN ('admin', 'member')),
    basis text NOT NULL CHECK (basis IN ('explicit', 'tesla')),
    joined_at timestamptz NOT NULL DEFAULT now(),
    verified_until timestamptz,
    suspended_at timestamptz,
    confirmed_by_account_id text REFERENCES public."User"(id) ON DELETE SET NULL,
    CHECK (role <> 'admin' OR basis = 'explicit'),
    CHECK ((basis = 'tesla') = (verified_until IS NOT NULL)),
    CHECK (basis = 'explicit' OR confirmed_by_account_id IS NULL)
);
CREATE TABLE IF NOT EXISTS public."HomeMembershipRemoval" (
    home_id uuid NOT NULL REFERENCES public."Home"(id) ON DELETE CASCADE,
    account_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE,
    PRIMARY KEY (home_id, account_id),
    removed_at timestamptz NOT NULL DEFAULT now(),
    removed_by_account_id text REFERENCES public."User"(id) ON DELETE SET NULL
);
ALTER TABLE public."HomeMembership" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."HomeMembershipRemoval" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."HomeMembership", public."HomeMembershipRemoval" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."HomeMembership", public."HomeMembershipRemoval" TO service_role;

-- Persist a cutoff independently of token replacement. auth_lost_at
-- also includes transient errors, which do not invalidate existing proof.
ALTER TABLE public."User" ADD COLUMN IF NOT EXISTS membership_proof_invalidated_at timestamptz;
CREATE OR REPLACE FUNCTION public.invalidate_membership_proof() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.auth_status='revoked' OR NEW.tesla_refresh_state='reconnect_required'
       OR NULLIF(NEW.refresh_token, '') IS NULL THEN
        NEW.membership_proof_invalidated_at := clock_timestamp();
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.invalidate_membership_proof() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS invalidate_membership_proof ON public."User";
CREATE TRIGGER invalidate_membership_proof BEFORE UPDATE OF auth_status, tesla_refresh_state, refresh_token
    ON public."User" FOR EACH ROW EXECUTE FUNCTION public.invalidate_membership_proof();
UPDATE public."User" SET membership_proof_invalidated_at=now()
WHERE membership_proof_invalidated_at IS NULL AND (auth_status='revoked'
    OR tesla_refresh_state='reconnect_required' OR NULLIF(refresh_token, '') IS NULL);

-- Cover old writers throughout the backfill. Only a current mapping with
-- recorded creator evidence can seed a legacy Admin. Never promote on retry.
LOCK TABLE public."Site", public."SiteMember" IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public."HomeMembership" (home_id, account_id, joined_at, role, basis, verified_until)
SELECT u.home_id, m.user_id, m.joined_at,
    CASE WHEN s.created_by_user_id = m.user_id THEN 'admin' ELSE 'member' END,
    CASE WHEN s.created_by_user_id = m.user_id THEN 'explicit' ELSE 'tesla' END,
    CASE WHEN s.created_by_user_id IS DISTINCT FROM m.user_id
         THEN m.last_seen_in_tesla_at + interval '48 hours' END
FROM public."SiteMember" m JOIN public."Site" s ON s.id=m.site_id
JOIN public."UtilityService" u ON u.id=s.utility_service_id
WHERE NOT EXISTS (SELECT FROM public."HomeMembershipRemoval" r
                  WHERE r.home_id=u.home_id AND r.account_id=m.user_id)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION public.seed_home_creator() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    INSERT INTO public."HomeMembership" (home_id, account_id, role, basis)
    SELECT home_id, NEW.created_by_user_id, 'admin', 'explicit'
    FROM public."UtilityService" WHERE id=NEW.utility_service_id;
    RETURN NULL;
END $$;
-- AFTER triggers run alphabetically, after provisional_system_parents.
DROP TRIGGER IF EXISTS seed_home_creator ON public."Site";
CREATE TRIGGER seed_home_creator AFTER INSERT ON public."Site"
    FOR EACH ROW WHEN (NEW.created_by_user_id IS NOT NULL) EXECUTE FUNCTION public.seed_home_creator();

-- Temporary bridge for one system per Home. Loss of a provider mapping
-- retires only conditional membership. Archive state stays on SiteMember.
CREATE OR REPLACE FUNCTION public.mirror_home_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    parent uuid;
BEGIN
    IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND
        (OLD.site_id, OLD.user_id) IS DISTINCT FROM (NEW.site_id, NEW.user_id)) THEN
        DELETE FROM public."HomeMembership" h USING public."Site" s, public."UtilityService" u
        WHERE s.id=OLD.site_id AND s.utility_service_id=u.id AND h.home_id=u.home_id
          AND h.account_id=OLD.user_id AND h.basis='tesla' AND h.suspended_at IS NULL;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN NULL; END IF;

    SELECT u.home_id INTO STRICT parent FROM public."Site" s
    JOIN public."UtilityService" u ON u.id=s.utility_service_id WHERE s.id=NEW.site_id;
    PERFORM FROM public."Home" WHERE id=parent FOR NO KEY UPDATE;
    IF NOT EXISTS (SELECT FROM public."HomeMembershipRemoval"
                   WHERE home_id=parent AND account_id=NEW.user_id) THEN
        INSERT INTO public."HomeMembership" AS h (home_id, account_id, role, basis, joined_at, verified_until)
        VALUES (parent, NEW.user_id, 'member', 'tesla', NEW.joined_at, NEW.last_seen_in_tesla_at + interval '48 hours')
        ON CONFLICT (home_id, account_id) DO UPDATE SET verified_until=EXCLUDED.verified_until
        WHERE h.basis='tesla';
    END IF;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS mirror_home_membership ON public."SiteMember";
CREATE TRIGGER mirror_home_membership AFTER INSERT OR DELETE OR UPDATE OF site_id, user_id, last_seen_in_tesla_at
    ON public."SiteMember" FOR EACH ROW EXECUTE FUNCTION public.mirror_home_membership();

CREATE OR REPLACE FUNCTION public.retire_home_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM FROM public."Home" WHERE id=NEW.home_id FOR NO KEY UPDATE;
    DELETE FROM public."HomeMembership" WHERE home_id=NEW.home_id AND account_id=NEW.account_id;
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS retire_home_membership ON public."HomeMembershipRemoval";
CREATE TRIGGER retire_home_membership AFTER INSERT ON public."HomeMembershipRemoval"
    FOR EACH ROW EXECUTE FUNCTION public.retire_home_membership();
REVOKE ALL ON FUNCTION public.seed_home_creator(), public.mirror_home_membership(),
    public.retire_home_membership() FROM PUBLIC, anon, authenticated;

-- Diagnostics only. Compare both directions, including explicit members
-- without a mapping. Neither column grants equipment or application access.
CREATE OR REPLACE VIEW public.home_membership_comparison WITH (security_invoker=true) AS
WITH systems AS (
    SELECT s.id AS site_id, u.home_id FROM public."Site" s
    JOIN public."UtilityService" u ON u.id=s.utility_service_id
), accounts AS (
    SELECT site_id, user_id AS account_id FROM public."SiteMember"
    UNION
    SELECT s.site_id, h.account_id FROM systems s JOIN public."HomeMembership" h USING (home_id)
)
SELECT a.site_id, s.home_id, a.account_id, h.role, h.basis,
    (m.user_id IS NOT NULL AND m.access_suspended_at IS NULL AND p.is_active IS TRUE) AS legacy_access,
    (p.is_active IS TRUE AND h.account_id IS NOT NULL AND r.account_id IS NULL
     AND h.suspended_at IS NULL AND m.access_suspended_at IS NULL AND
     (h.basis='explicit' OR (m.user_id IS NOT NULL AND h.verified_until > now()
        AND (p.membership_proof_invalidated_at IS NULL OR m.last_seen_in_tesla_at > p.membership_proof_invalidated_at)
        AND NULLIF(p.refresh_token, '') IS NOT NULL AND p.auth_status IS DISTINCT FROM 'revoked'
        AND p.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'))) AS candidate_access
FROM accounts a JOIN systems s USING (site_id) JOIN public."User" p ON p.id=a.account_id
LEFT JOIN public."SiteMember" m ON m.site_id=a.site_id AND m.user_id=a.account_id
LEFT JOIN public."HomeMembership" h ON h.home_id=s.home_id AND h.account_id=a.account_id
LEFT JOIN public."HomeMembershipRemoval" r ON r.home_id=s.home_id AND r.account_id=a.account_id;
REVOKE ALL ON public.home_membership_comparison FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.home_membership_comparison TO service_role;
COMMIT;
