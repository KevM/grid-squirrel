-- Migration: battery_reserve_verification
-- Created at: 2026-12-19T00:16:07.875Z

-- The existing hold's RLS applies. Historical holds are deliberately not queued.
BEGIN;
ALTER TABLE "BatteryHold"
  ADD COLUMN IF NOT EXISTS verify_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS verify_owner uuid,
  ADD COLUMN IF NOT EXISTS verify_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS verify_result text;
CREATE INDEX IF NOT EXISTS battery_hold_verification_due ON "BatteryHold"(verify_due_at)
  WHERE verify_due_at IS NOT NULL;

-- Tie readback to the same commit as the command acknowledgement, including
-- transitions made by older servers during a rolling deployment.
CREATE OR REPLACE FUNCTION schedule_battery_reserve_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN RETURN NEW; END IF;
  NEW.verify_owner := NULL;
  NEW.verify_result := NULL;
  NEW.verify_attempts := 0;
  NEW.verify_due_at := CASE WHEN NEW.status = 'active'
    OR (TG_OP = 'UPDATE' AND NEW.status = 'restored')
    THEN clock_timestamp() + interval '5 minutes' END;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS schedule_reserve_check ON "BatteryHold";
CREATE TRIGGER schedule_reserve_check BEFORE INSERT OR UPDATE OF status ON "BatteryHold"
  FOR EACH ROW EXECUTE FUNCTION schedule_battery_reserve_check();
COMMIT;
