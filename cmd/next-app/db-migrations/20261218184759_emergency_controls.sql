-- Migration: emergency_controls
-- Created at: 2026-12-19T00:47:59.225Z

BEGIN;
-- Keep the original singleton and its RLS so the documented Battery Saver
-- operator SQL and existing restore clients keep working during rollout.
ALTER TABLE "BatterySaverControl"
  ADD COLUMN IF NOT EXISTS tariff_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS registration_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ai_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS billing_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS trmnl_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS calendars_paused boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "EmergencyControlAudit" (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor text NOT NULL,
  control text NOT NULL,
  paused boolean NOT NULL
);
ALTER TABLE "EmergencyControlAudit" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "EmergencyControlAudit" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "EmergencyControlAudit" TO service_role;
REVOKE ALL ON SEQUENCE "EmergencyControlAudit_id_seq" FROM PUBLIC, anon, authenticated;
GRANT ALL ON SEQUENCE "EmergencyControlAudit_id_seq" TO service_role;

CREATE OR REPLACE FUNCTION audit_emergency_control() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.revision := OLD.revision;
  IF NEW IS DISTINCT FROM OLD THEN
    NEW.revision := OLD.revision + 1;
    INSERT INTO "EmergencyControlAudit"(actor, control, paused)
      SELECT COALESCE(NULLIF(current_setting('pwusage.operator', true), ''), 'sql:' || current_user),
             key, value::boolean
      FROM jsonb_each_text(to_jsonb(NEW))
      WHERE right(key, 7) = '_paused' AND value IS DISTINCT FROM (to_jsonb(OLD)->>key);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS audit_emergency_control ON "BatterySaverControl";
CREATE TRIGGER audit_emergency_control BEFORE UPDATE ON "BatterySaverControl"
  FOR EACH ROW EXECUTE FUNCTION audit_emergency_control();

-- AFTER INSERT deliberately excludes ON CONFLICT DO UPDATE for returning Tesla users.
CREATE OR REPLACE FUNCTION enforce_registration_pause() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "BatterySaverControl" WHERE singleton AND NOT registration_paused FOR SHARE) THEN
    RAISE EXCEPTION 'Registration paused' USING ERRCODE = 'GS001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS enforce_registration_pause ON "User";
CREATE TRIGGER enforce_registration_pause AFTER INSERT ON "User"
  FOR EACH ROW EXECUTE FUNCTION enforce_registration_pause();
COMMIT;
