-- Migration: protect_battery_start_identity
-- Created at: 2026-12-21T04:42:34.933Z

BEGIN;
-- The updating transaction owns the Site row lock. A start takes FOR SHARE
-- before claiming, so this check sees an earlier claim even after waiting.
CREATE OR REPLACE FUNCTION public.protect_battery_start_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public."BatteryHoldStartClaim"
        WHERE claim_key = COALESCE(OLD.tesla_hardware_id, 'site:' || OLD.id)
          AND expires_at > clock_timestamp()
    ) THEN
        RAISE EXCEPTION 'Battery Saver start in progress, retry hardware discovery'
            USING ERRCODE = '40001';
    END IF;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER protect_battery_start_identity
BEFORE UPDATE OF tesla_hardware_id ON public."Site"
FOR EACH ROW WHEN (NEW.tesla_hardware_id IS NOT NULL
    AND OLD.tesla_hardware_id IS DISTINCT FROM NEW.tesla_hardware_id)
EXECUTE FUNCTION public.protect_battery_start_identity();
COMMIT;
