-- Migration: support_audit_second_purge
-- Twelve hours after the daily account check. A separate endpoint keeps
-- account and Tesla work out of this run, including during mixed deployments.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NULL THEN RETURN; END IF;

  PERFORM cron.schedule(
    'support-audit-purge-trigger',
    '21 20 * * *',
    $cron$
    SELECT net.http_get(
      url := target.url,
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
      ),
      timeout_milliseconds := 65000
    )
    FROM (
      SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/support-audit-purge') AS url
      FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
    ) target
    WHERE target.url LIKE 'https://%/api/cron/support-audit-purge';
    $cron$
  );
END $$;
