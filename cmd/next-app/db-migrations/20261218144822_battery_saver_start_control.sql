-- Migration: battery_saver_start_control
-- Created at: 2026-12-18T20:48:22.319Z

BEGIN;
CREATE TABLE IF NOT EXISTS "BatterySaverControl" (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  starts_paused boolean NOT NULL
);
ALTER TABLE "BatterySaverControl" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "BatterySaverControl" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "BatterySaverControl" TO service_role;

-- Reapplying the migration must never clear an operator's pause.
INSERT INTO "BatterySaverControl" (starts_paused) VALUES (false)
ON CONFLICT (singleton) DO NOTHING;
COMMIT;
