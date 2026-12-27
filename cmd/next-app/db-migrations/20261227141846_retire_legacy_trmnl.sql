-- Migration: retire_legacy_trmnl
-- Created at: 2026-12-27T20:18:46.518Z

BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;
SET LOCAL lock_timeout = '3s';

-- Bind approval to each installation, including pending setups and re-pairing.
-- Exclude mutable display preferences and never return bearer tokens.
CREATE OR REPLACE VIEW public.legacy_cutoff_review WITH (security_invoker=true) AS
SELECT count(DISTINCT e.account_id) AS accounts, count(*) AS systems,
    encode(sha256(convert_to(jsonb_agg(jsonb_build_array(
        e.account_id, a.tesla_credential_generation, extract(epoch FROM a.auth_lost_at),
        m.site_id, m.tesla_energy_site_id, s.tesla_hardware_id, s.utility_service_id, u.home_id,
        (SELECT jsonb_agg(jsonb_build_array(t.id,t.installed_by_user_id,t.uuid,
            t.plugin_setting_id,t.plugin_setting_id_verified,
            coalesce(t.access_token_fp, encode(sha256(convert_to(t.access_token,'UTF8')), 'hex'))) ORDER BY t.id)
         FROM "TrmnlInstallation" t WHERE t.site_id=m.site_id)
    ) ORDER BY e.account_id COLLATE "C", m.site_id COLLATE "C")::text, 'UTF8')), 'hex') AS fingerprint
FROM legacy_cutoff_eligibility e
JOIN "User" a ON a.id=e.account_id
JOIN "SiteMember" m ON m.user_id=e.account_id
JOIN "Site" s ON s.id=m.site_id
JOIN "UtilityService" u ON u.id=s.utility_service_id
WHERE e.disposition='candidate';
REVOKE ALL ON public.legacy_cutoff_review FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.activate_legacy_setup(expected_fingerprint text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp
SET lock_timeout='3s' SET row_security=off AS $$
BEGIN
    -- Stabilize the installation list before freeze rechecks the reviewed fingerprint.
    LOCK TABLE "TrmnlInstallation" IN SHARE ROW EXCLUSIVE MODE;
    PERFORM public.freeze_legacy_cutoff(expected_fingerprint);
    LOCK TABLE "SiteCalendarSubscription", "SiteIgnoredLocation" IN SHARE MODE;
    IF EXISTS (SELECT FROM "LegacyCutoffSystem" c WHERE
        EXISTS (SELECT FROM "SiteCalendarSubscription" WHERE site_id=c.energy_system_id)
        OR EXISTS (SELECT FROM "SiteIgnoredLocation" WHERE site_id=c.energy_system_id)
        OR EXISTS (SELECT FROM "TrmnlInstallation" t WHERE t.site_id=c.energy_system_id
                   AND t.installed_by_user_id IS DISTINCT FROM c.account_id)) THEN
        RAISE EXCEPTION 'Review dependent legacy settings before cutover' USING ERRCODE='GS013';
    END IF;
    -- Retire pending and paired credentials together, before the membership cascade.
    DELETE FROM "TrmnlInstallation" t USING "LegacyCutoffSystem" c
        WHERE t.site_id=c.energy_system_id AND t.installed_by_user_id=c.account_id;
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
