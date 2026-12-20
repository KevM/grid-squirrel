-- Dev-only: scrub the prod -> dev copy. CI runs it in the same transaction as
-- the data restore, so beta and the dev pg_cron jobs never see unscrubbed rows.
-- Idempotent; each rule is skipped while its table does not exist.
--
-- User emails are retained. TRMNL credentials are cleared; reconnect a separate
-- dev installation after each copy. User Tesla tokens are cleared: Tesla refresh tokens are single-use, so
-- beta refreshing a copied token races prod for the same grant (see
-- docs/dev-database-copy.md). Sign in on beta to get beta's own grant.
-- Set here, not only in the guard: psql ignores a \set made inside an included
-- file when deciding whether the including file stops.
\set ON_ERROR_STOP on
\ir assert-dev-database.sql

DO $$
BEGIN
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
    -- Prod's R2 deletion queue. Inert on Dev (its sweep touches only the dev bucket),
    -- but no Dev row may ever ask for a prod object to be deleted. The archive object
    -- copy step drops the ones its repoint creates (scripts/copy-dev-archive-objects.ts).
    IF to_regclass('public."ArchiveObjectTombstone"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."ArchiveObjectTombstone"';
    END IF;
    -- Production installation credentials must not authenticate against dev.
    IF to_regclass('public."TrmnlInstallation"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."TrmnlInstallation" SET access_token = NULL, refresh_token = NULL WHERE access_token IS NOT NULL OR refresh_token IS NOT NULL';
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'TrmnlInstallation' AND column_name = 'access_token_fp') THEN
            EXECUTE 'UPDATE public."TrmnlInstallation" SET access_token_fp = NULL WHERE access_token_fp IS NOT NULL';
        END IF;
    END IF;
    -- Tesla credentials: a copied refresh token is prod's live grant. Whichever
    -- environment rotates it second presents a consumed token, and Tesla's
    -- reuse detection can revoke prod's grant. 'revoked' shows beta's reconnect
    -- state; signing in on beta writes a separate grant.
    IF to_regclass('public."User"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."User" SET access_token = NULL, refresh_token = NULL, auth_status = ''revoked''
            WHERE access_token IS NOT NULL OR refresh_token IS NOT NULL';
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
                refresh_lock_expires = 0, tesla_refresh_attempt_id = NULL
            WHERE tesla_refresh_state IS DISTINCT FROM ''reconnect_required'' OR is_refreshing <> 0';
    END IF;
    -- Live Activity push tokens: beta must never push to copied prod registrations.
    IF to_regclass('public."BatteryHoldActivity"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."BatteryHoldActivity"';
    END IF;
    -- Reset mid-flight tariff re-attribution jobs so a restored copy never fires background workers on dev/beta.
    -- Calendar subscriptions: the encrypted .ics URL is a bearer secret for a prod user's
    -- calendar. Their trip forecasts cascade.
    IF to_regclass('public."SiteCalendarSubscription"') IS NOT NULL THEN
        EXECUTE 'DELETE FROM public."SiteCalendarSubscription"';
    END IF;
    IF to_regclass('public."SiteTariffReattribution"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."SiteTariffReattribution" SET status = ''idle'', cursor_day_start = NULL WHERE status IN (''pending'', ''running'')';
    END IF;
    -- Park OpenEI rate estimate checks for every copied site except an admin's own, which
    -- live checks use, so the dev cron does not rerun prod's estimates (and queue
    -- re-attribution) across the whole copy. A site without a row would be due at once.
    IF to_regclass('public."SiteUtility"') IS NOT NULL THEN
        EXECUTE 'INSERT INTO public."SiteUtility" (site_id, choice, status, next_check_at)
            SELECT id, ''auto'', ''ready'', ''infinity'' FROM public."Site" s
            WHERE NOT EXISTS (SELECT 1 FROM public."User" u WHERE u.id = s.user_id AND ''admin'' = ANY(u.roles))
            ON CONFLICT (site_id) DO UPDATE SET next_check_at = ''infinity'',
                status = CASE WHEN public."SiteUtility".status IN (''pending'', ''running'') THEN ''ready'' ELSE public."SiteUtility".status END';
    END IF;
END
$$;
