-- Defense in depth for isolated migration scratch only. Source keys and
-- history remain protected. Never publish this schema to a runtime.
\set ON_ERROR_STOP on
\ir assert-migration-copy.sql

DO $$
DECLARE
    relation_name text;
    field record;
BEGIN
    -- Delete dependent records explicitly even on schemas without cascades.
    FOREACH relation_name IN ARRAY ARRAY[
        'SiteIgnoredLocation', 'SiteProcessedCalendarTrip', 'SiteCalendarTripForecast',
        'TrmnlInstallation', 'RevokedWebSession', 'SessionCarryover',
        'IntegrationCredential', 'IntegrationGrant', 'GrantRateLimit',
        'BatteryHoldStartClaim', 'TeslaTariffSyncAttempt', 'VehicleSocSnapshot',
        'SiteDayYearFile', 'HomeInvitation'
    ] LOOP
        IF to_regclass(format('public.%I', relation_name)) IS NOT NULL THEN
            EXECUTE format('DELETE FROM public.%I', relation_name);
        END IF;
    END LOOP;

    -- Conditional for migration snapshots on either side of a column addition.
    FOR field IN
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND (
            (table_name = 'User' AND column_name IN
                ('display_name', 'tesla_email', 'tesla_subject', 'webauthn_user_handle',
                 'email_verified_at', 'roles', 'is_active'))
            OR (table_name = 'Site' AND column_name IN
                ('name', 'json', 'live_status_cache', 'tesla_connection_user_id', 'tesla_hardware_id'))
        )
    LOOP
        EXECUTE format('UPDATE public.%I SET %I = %s', field.table_name, field.column_name,
            CASE field.column_name WHEN 'roles' THEN 'ARRAY[]::text[]'
                WHEN 'is_active' THEN 'false' WHEN 'name' THEN quote_literal('Development home')
                ELSE 'NULL' END);
    END LOOP;
    IF to_regclass('public."SiteMember"') IS NOT NULL THEN
        WITH numbered AS (
            SELECT site_id, user_id, row_number() OVER (ORDER BY site_id, user_id) AS n
            FROM public."SiteMember"
        )
        UPDATE public."SiteMember" m SET tesla_energy_site_id = 'copy-' || n,
            commands_denied_at = coalesce(commands_denied_at, now())
        FROM numbered WHERE m.site_id = numbered.site_id AND m.user_id = numbered.user_id;
    END IF;
    -- A restored copy can have disabled triggers. Never retain a provider ID
    -- or allow commands in a mirror that missed the update above.
    IF to_regclass('public."SystemConnection"') IS NOT NULL THEN
        IF EXISTS (
            SELECT FROM public."SystemConnection" c FULL JOIN public."SiteMember" m
                ON (c.energy_system_id, c.account_id) = (m.site_id, m.user_id)
            WHERE c.resource_id IS DISTINCT FROM m.tesla_energy_site_id
               OR c.commands_denied_at IS NULL
               OR c.commands_denied_at IS DISTINCT FROM m.commands_denied_at
        ) THEN
            RAISE EXCEPTION 'System connection scrub mismatch';
        END IF;
    END IF;
    -- Older backups can predate the removal of diagnostic grants.
    IF to_regclass('public."SupportAccessGrant"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."SupportAccessGrant"';
    END IF;
    IF to_regclass('public."SupportAccessView"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."SupportAccessView"';
    END IF;
    IF to_regclass('public."SupportAccessAudit"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."SupportAccessAudit"';
    END IF;
    -- Sign-in challenges, passkeys and rate limits belong to their original environment.
    IF to_regclass('public."EmailChallenge"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."EmailChallenge"';
    END IF;
    IF to_regclass('public."WebAuthnChallenge"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."WebAuthnChallenge"';
    END IF;
    IF to_regclass('public."Passkey"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."Passkey"';
    END IF;
    IF to_regclass('public."AuthRateLimit"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."AuthRateLimit"';
    END IF;
    -- One-time mobile login codes: short-lived, never needed on a copy.
    IF to_regclass('public."MobileLoginHandoff"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."MobileLoginHandoff"';
    END IF;
    -- One-time mobile connect tickets (hashed): short-lived, never needed on a copy.
    IF to_regclass('public."MobileConnectTicket"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."MobileConnectTicket"';
    END IF;
    -- One-time TRMNL manage handoffs: short-lived, contain raw provider JWTs.
    IF to_regclass('public."TrmnlManageHandoff"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."TrmnlManageHandoff"';
    END IF;
    -- OAuth 2.1 / MCP clients, auth codes, grants (cascades to OAuthGrantSite), and tokens:
    -- environment-specific credentials must never be copied from prod to dev.
    IF to_regclass('public."OAuthToken"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."OAuthToken"';
    END IF;
    IF to_regclass('public."OAuthAuthCode"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."OAuthAuthCode"';
    END IF;
    IF to_regclass('public."OAuthGrant"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."OAuthGrant"';
    END IF;
    IF to_regclass('public."OAuthClient"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."OAuthClient"';
    END IF;
    -- Erasure manifests retain production object locations for verification.
    IF to_regclass('public."ArchiveErasure"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."ArchiveErasure"';
    END IF;
    -- Never retain production object deletion requests in scratch.
    IF to_regclass('public."ArchiveObjectTombstone"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."ArchiveObjectTombstone"';
    END IF;
    -- Keep keys for migration joins only. No user is a beta exception.
    IF to_regclass('public."User"') IS NOT NULL THEN
        WITH numbered AS (SELECT id, row_number() OVER (ORDER BY id) AS n FROM public."User")
        UPDATE public."User" u SET email = 'copy-' || n || '@example.invalid',
            access_token = NULL, refresh_token = NULL, auth_status = 'revoked'
        FROM numbered WHERE u.id = numbered.id;
    END IF;
    -- The refresh-token fingerprint (added after prod's first copies) describes the
    -- token just cleared; leaving it would pair a NULL token with a fingerprint.
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'User' AND column_name = 'refresh_token_fp') THEN
        EXECUTE 'UPDATE public."User" SET refresh_token_fp = NULL WHERE refresh_token_fp IS NOT NULL';
    END IF;
    -- Match the refresh state once prod has it: the migration that derives it
    -- from auth_status will not re-run on later copies, and a copy can catch
    -- prod mid-refresh.
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'User' AND column_name = 'tesla_refresh_state') THEN
        EXECUTE 'UPDATE public."User" SET tesla_refresh_state = ''reconnect_required'', is_refreshing = 0,
                refresh_lock_expires = 0, tesla_refresh_attempt_id = NULL';
    END IF;
    -- Live Activity push tokens: beta must never push to copied prod registrations.
    IF to_regclass('public."BatteryHoldActivity"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."BatteryHoldActivity"';
    END IF;
    -- Calendar subscriptions: the encrypted .ics URL is a bearer secret for a prod user's
    -- calendar. Derived trips and ignored places were removed above.
    IF to_regclass('public."SiteCalendarSubscription"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."SiteCalendarSubscription"';
    END IF;
    IF to_regclass('public."SiteTariffReattribution"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."SiteTariffReattribution" SET status = ''idle'', cursor_day_start = NULL WHERE status IN (''pending'', ''running'')';
    END IF;
    -- Park every copied site, including sites previously held by admins.
    IF to_regclass('public."SiteUtility"') IS NOT NULL THEN
        EXECUTE 'INSERT INTO public."SiteUtility" (site_id, choice, status, next_check_at)
            SELECT id, ''auto'', ''ready'', ''infinity'' FROM public."Site" s
            WHERE true
            ON CONFLICT (site_id) DO UPDATE SET next_check_at = ''infinity'',
                status = CASE WHEN public."SiteUtility".status IN (''pending'', ''running'') THEN ''ready'' ELSE public."SiteUtility".status END';
    END IF;
END
$$;
