-- Migration: calendar_retention_schedule
-- Created at: 2026-12-20T22:33:40.069Z

ALTER TABLE public."SiteCalendarTripForecast" ADD COLUMN IF NOT EXISTS prune_retry_at timestamptz;
CREATE INDEX IF NOT EXISTS calendar_trip_expiry ON public."SiteCalendarTripForecast" (end_at, site_id);
CREATE INDEX IF NOT EXISTS calendar_return_expiry ON public."SiteLoadProfile" (vehicle_unavailable_until)
  WHERE vehicle_unavailable_until IS NOT NULL;

SELECT cron.schedule(
  'calendar-retention-trigger',
  '* * * * *',
  $$
  SELECT net.http_get(
    url := target.url,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
    ),
    timeout_milliseconds := 65000
  )
  FROM (
    SELECT regexp_replace(decrypted_secret, '/api/cron/restore-reserve$', '/api/cron/calendar-retention') AS url
    FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1
  ) target
  WHERE target.url LIKE 'https://%/api/cron/calendar-retention'
    AND (EXISTS (SELECT 1 FROM public."SiteCalendarTripForecast" WHERE end_at <= now()
         GROUP BY site_id HAVING max(prune_retry_at) IS NULL OR max(prune_retry_at) <= now())
      OR EXISTS (SELECT 1 FROM public."SiteLoadProfile" WHERE vehicle_unavailable_until <= now())
      OR EXISTS (SELECT 1 FROM public."SiteProcessedCalendarTrip"));
  $$
);
