-- Migration: fresh_history_boundary
-- Created at: 2026-12-27T15:34:39.350Z

BEGIN;
SET LOCAL lock_timeout='3s';

-- A fresh system is born with its boundary. Never retrofit it onto a populated
-- system or let later discovery of an older installation date move it.
CREATE OR REPLACE FUNCTION public.keep_fresh_history_start() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='UPDATE' AND OLD.fresh_history_start IS DISTINCT FROM NEW.fresh_history_start THEN
        RAISE EXCEPTION 'Cannot change fresh history start' USING ERRCODE='GS014';
    END IF;
    IF NEW.fresh_history_start IS NOT NULL THEN
        -- JavaScript Dates truncate microseconds. Round up so an interval
        -- starting just before discovery never becomes eligible.
        IF TG_OP='INSERT' AND NEW.fresh_history_start > date_trunc('milliseconds', NEW.fresh_history_start) THEN
            NEW.fresh_history_start := date_trunc('milliseconds', NEW.fresh_history_start) + interval '1 millisecond';
        END IF;
        NEW.history_backfill_from := greatest(NEW.history_backfill_from, NEW.fresh_history_start);
    END IF;
    RETURN NEW;
END $$;

-- All day writers publish metadata in the same transaction as the payload,
-- attribution, latest sample and summaries. Reject an unsafe replacement whole.
CREATE OR REPLACE FUNCTION public.guard_fresh_history_day() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
    boundary timestamptz;
BEGIN
    SELECT fresh_history_start INTO boundary FROM public."Site" WHERE id=NEW.site_id;
    IF boundary IS NOT NULL AND (NEW.day_end <= boundary OR
        (NEW.sample_count > 0 AND (NEW.first_timestamp IS NULL OR NEW.first_timestamp < boundary))) THEN
        RAISE EXCEPTION 'Day contains history before onboarding' USING ERRCODE='GS014';
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.keep_fresh_history_start(), public.guard_fresh_history_day()
    FROM PUBLIC, anon, authenticated;

-- Cutover must still be off at upgrade. Refuse to grandfather prior samples
-- or cached summaries if an earlier build already populated a fresh system.
LOCK TABLE public."Site", public."EnergyDayArchive" IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public."Site" s JOIN public."EnergyDayArchive" a ON a.site_id=s.id
        WHERE s.fresh_history_start IS NOT NULL AND (a.day_end<=s.fresh_history_start OR
            (a.sample_count>0 AND (a.first_timestamp IS NULL OR a.first_timestamp<s.fresh_history_start)))) THEN
        RAISE EXCEPTION 'Review existing fresh system history' USING ERRCODE='GS014';
    END IF;
END $$;
UPDATE public."Site" SET history_backfill_from=fresh_history_start
WHERE fresh_history_start IS NOT NULL AND (history_backfill_from IS NULL OR history_backfill_from<fresh_history_start);

DROP TRIGGER IF EXISTS keep_fresh_history_start ON public."Site";
CREATE TRIGGER keep_fresh_history_start BEFORE INSERT OR UPDATE OF fresh_history_start, history_backfill_from
    ON public."Site" FOR EACH ROW EXECUTE FUNCTION public.keep_fresh_history_start();
DROP TRIGGER IF EXISTS guard_fresh_history_day ON public."EnergyDayArchive";
CREATE TRIGGER guard_fresh_history_day BEFORE INSERT OR UPDATE OF site_id, day_start, day_end, sample_count, first_timestamp, payload
    ON public."EnergyDayArchive" FOR EACH ROW EXECUTE FUNCTION public.guard_fresh_history_day();
COMMIT;
