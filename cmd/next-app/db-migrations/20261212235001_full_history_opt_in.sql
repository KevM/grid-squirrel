-- Migration: full_history_opt_in
-- Created at: 2026-12-12T18:12:19Z
-- Spec: docs/superpowers/specs/2026-12-12-full-history-opt-in-design.md

-- The walk back to install (backfill-history.ts) now runs only for sites a member opted into
-- (history_opted_in_at) or whose walk already started (a SiteHistoryBackfill row). first_active_on,
-- last_active_on and active_days record the site's first and last day with samples and how many days
-- it has; history_opted_in_at is set by POST /api/site/[id]/history/opt-in.
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS first_active_on date;
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS last_active_on date;
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS active_days integer NOT NULL DEFAULT 0;
ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS history_opted_in_at timestamptz;

-- The walk's selection, as findSites (backfill-history.ts) reads it, minus LIMIT and the site allowlist.
-- The connection account is COALESCE(tesla_connection_user_id, user_id), as in the cron gate of
-- 20261212075316_cron_gate_backfill_and_check_users.sql. src/lib/full-history/walk-sql.ts holds the same
-- clauses for findSites; history-backfill-gate.postgres.test.ts keeps the two in step.
CREATE OR REPLACE FUNCTION public.history_backfill_due(at timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM "Site" s
    JOIN "User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
    LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
    WHERE b.finished_at IS NULL
      AND (b.next_attempt_at IS NULL OR b.next_attempt_at <= at)
      AND u.is_active = true
      AND NULLIF(u.refresh_token, '') IS NOT NULL
      AND u.auth_status IS DISTINCT FROM 'revoked'
      AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
      AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
      AND (u.tesla_history_retry_after IS NULL OR u.tesla_history_retry_after <= at)
      AND s.timezone IS NOT NULL
      AND EXISTS (SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id = s.id AND a.status IS DISTINCT FROM 'empty')
      AND (EXISTS (SELECT 1 FROM "TariffEffectivePeriod" p WHERE p.site_id = s.id)
           OR EXISTS (SELECT 1 FROM "Tariff" t WHERE t.site_id = s.id AND t.is_current))
      AND (s.history_opted_in_at IS NOT NULL OR b.site_id IS NOT NULL)
  );
$fn$;
REVOKE ALL ON FUNCTION public.history_backfill_due(timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.history_backfill_due(timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.history_backfill_due(timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.history_backfill_due(timestamptz) TO service_role;

-- The schedules need pg_cron/pg_net and the Vault secrets, which only Supabase has.
-- Same schedule, target and timeout as 20261212075316_cron_gate_backfill_and_check_users.sql; only the gate
-- changes. Before this, the job called the route every 10 minutes and most calls found no site. The route's
-- size, backlog and dev checks stay in the route.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;
  PERFORM cron.schedule(
    'backfill-history-trigger',
    '4-59/10 * * * *',
    $cron$
    SELECT net.http_get(
      url := target.url,
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
      ),
      timeout_milliseconds := 65000
    )
    FROM (
      SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/backfill-history') AS url
      FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
    ) target
    WHERE target.url LIKE 'https://%/api/cron/backfill-history'
      AND public.history_backfill_due();
    $cron$
  );
END $$;
