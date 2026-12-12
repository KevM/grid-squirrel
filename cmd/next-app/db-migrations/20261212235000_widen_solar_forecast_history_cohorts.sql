-- Migration: widen_solar_forecast_history_cohorts
-- Created at: 2026-12-12T18:02:03.856Z

-- TODO: If this migration creates a new table, you MUST enable Row Level Security (RLS)!
-- ALTER TABLE "MyNewTable" ENABLE ROW LEVEL SECURITY;
-- REVOKE ALL ON "MyNewTable" FROM PUBLIC;
-- REVOKE ALL ON "MyNewTable" FROM anon;
-- REVOKE ALL ON "MyNewTable" FROM authenticated;
-- GRANT ALL ON "MyNewTable" TO service_role;
--
-- If using serial/sequence:
-- GRANT ALL ON SEQUENCE "MyNewTable_id_seq" TO service_role;

-- Week-ahead solar: a third correction cohort for forecasts fetched two or more local days ahead.
-- The original inline CHECK was auto-named "SolarForecastHistory_cohort_check".
ALTER TABLE "SolarForecastHistory" DROP CONSTRAINT IF EXISTS "SolarForecastHistory_cohort_check";
ALTER TABLE "SolarForecastHistory" DROP CONSTRAINT IF EXISTS "SolarForecastHistory_cohort_check_v2";
ALTER TABLE "SolarForecastHistory"
  ADD CONSTRAINT "SolarForecastHistory_cohort_check_v2"
  CHECK (cohort IN ('same_day', 'day_ahead', 'later_days'));
