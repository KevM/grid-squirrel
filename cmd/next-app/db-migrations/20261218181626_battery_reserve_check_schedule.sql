-- Migration: battery_reserve_check_schedule
-- Created at: 2026-12-19T00:16:26.087Z

SELECT cron.schedule(
  'restore-reserve-trigger',
  '*/5 * * * *',
  $$
  SELECT net.http_get(
    url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' LIMIT 1),
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
    ),
    timeout_milliseconds := 65000
  )
  WHERE EXISTS (SELECT 1 FROM public."BatteryHold" WHERE status = 'active')
     OR EXISTS (SELECT 1 FROM public."BatteryHold" WHERE verify_due_at <= now())
     OR EXISTS (
       SELECT 1 FROM public."BatteryHoldActivity"
       WHERE delivery_state IN ('pending', 'current')
          OR (delivery_state <> 'disabled' AND expires_at <= now())
          OR expires_at <= now() - interval '24 hours'
          OR (delivery_state = 'disabled' AND updated_at <= now() - interval '24 hours')
     );
  $$
);
