-- Migration: legacy_fresh_setup
-- Created at: 2026-12-27T15:21:56.287Z

BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public."Site" ADD COLUMN IF NOT EXISTS legacy_retired_at timestamptz;
ALTER TABLE public."Site" ADD COLUMN IF NOT EXISTS fresh_history_start timestamptz;
ALTER TABLE public."LegacyCutoffAccount" ADD COLUMN IF NOT EXISTS activated_at timestamptz;

-- Keep the barrier on the retained system even after the account is erased.
CREATE OR REPLACE FUNCTION public.guard_retired_system() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF TG_TABLE_NAME='SiteMember' THEN
        -- Also fail closed if a pre-cutover app tries to assign a provider ID directly.
        PERFORM FROM public."Site" s WHERE s.id=NEW.site_id AND
            (s.legacy_retired_at IS NOT NULL OR (s.fresh_history_start IS NULL AND EXISTS (
                SELECT FROM public."LegacyCutoffAccount" c WHERE c.account_id=NEW.user_id
                  AND c.activated_at IS NOT NULL) AND NOT EXISTS (
                SELECT FROM public."UtilityService" u JOIN public."HomeMembership" h USING (home_id)
                WHERE u.id=s.utility_service_id AND h.account_id=NEW.user_id
                  AND h.basis='explicit' AND h.suspended_at IS NULL AND NOT EXISTS (
                      SELECT FROM public."HomeMembershipRemoval" r
                      WHERE r.home_id=h.home_id AND r.account_id=h.account_id))));
        IF NOT FOUND THEN RETURN NEW; END IF;
    ELSIF NEW.legacy_retired_at IS NULL OR
          (NEW.user_id IS NULL AND NEW.tesla_connection_user_id IS NULL) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Retired system cannot be reattached' USING ERRCODE='GS012';
END $$;
REVOKE ALL ON FUNCTION public.guard_retired_system() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_retired_member ON public."SiteMember";
CREATE TRIGGER guard_retired_member BEFORE INSERT OR UPDATE OF site_id, user_id ON public."SiteMember"
FOR EACH ROW EXECUTE FUNCTION public.guard_retired_system();
DROP TRIGGER IF EXISTS guard_retired_owner ON public."Site";
CREATE TRIGGER guard_retired_owner BEFORE UPDATE OF user_id, tesla_connection_user_id ON public."Site"
FOR EACH ROW EXECUTE FUNCTION public.guard_retired_system();

-- Separate from the dry run and snapshot-only rehearsal. The freeze holds
-- all eligibility locks until this transaction commits or rolls back.
CREATE OR REPLACE FUNCTION public.activate_legacy_setup(expected_fingerprint text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp
SET lock_timeout='3s' SET row_security=off AS $$
BEGIN
    PERFORM public.freeze_legacy_cutoff(expected_fingerprint);
    -- A membership deletion would cascade to personal configuration. Stop for
    -- operator review instead of silently deleting subscriptions or devices.
    LOCK TABLE "SiteCalendarSubscription", "SiteIgnoredLocation", "TrmnlInstallation" IN SHARE MODE;
    IF EXISTS (SELECT FROM "LegacyCutoffSystem" c WHERE
        EXISTS (SELECT FROM "SiteCalendarSubscription" WHERE site_id=c.energy_system_id)
        OR EXISTS (SELECT FROM "SiteIgnoredLocation" WHERE site_id=c.energy_system_id)
        OR EXISTS (SELECT FROM "TrmnlInstallation" WHERE site_id=c.energy_system_id)) THEN
        RAISE EXCEPTION 'Review dependent legacy settings before cutover' USING ERRCODE='GS013';
    END IF;
    UPDATE "LegacyCutoffAccount" SET activated_at=clock_timestamp();
    UPDATE "User" a SET session_version=session_version+1
        FROM "LegacyCutoffAccount" c WHERE c.account_id=a.id;
    UPDATE "Site" s SET legacy_retired_at=now(), user_id=NULL, tesla_connection_user_id=NULL,
        orphaned_at=coalesce(orphaned_at,now())
        FROM "LegacyCutoffSystem" c WHERE c.energy_system_id=s.id;
    UPDATE "BatteryHoldActivity" a SET delivery_state='disabled', disabled_reason='membership_removed',
        push_token=NULL, claim_owner=NULL, claim_expires_at=NULL, updated_at=now()
        FROM "BatteryHold" b JOIN "LegacyCutoffSystem" c ON c.energy_system_id=b.site_id
        WHERE a.hold_id=b.id AND a.user_id=c.account_id;
    -- Existing departure triggers revoke grants and remove the conditional
    -- membership and SystemConnection. Old readings stay on the original ID.
    DELETE FROM "SiteMember" m USING "LegacyCutoffSystem" c
        WHERE m.site_id=c.energy_system_id AND m.user_id=c.account_id;
END $$;
REVOKE ALL ON FUNCTION public.activate_legacy_setup(text) FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
