-- Keep route validity separate from the feed's reparse schedule. Replacement
-- trips default to fresh, including when an older server performs the sync.
BEGIN;
-- Finish older location writes before the backfill takes its snapshot.
-- Hold new writes until the trigger can mark their trips.
LOCK TABLE public."SiteSolarLayout" IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE public."SiteCalendarTripForecast"
  ADD COLUMN IF NOT EXISTS home_changed boolean;

-- A legacy feed invalidated since its last parse can still carry pre-move
-- routes. A same-coordinate save also advances location_set_at, so prefer
-- one conservative refresh for ambiguous legacy rows.
UPDATE public."SiteCalendarTripForecast" t SET home_changed = true
FROM public."SiteCalendarSubscription" s
JOIN public."SiteSolarLayout" l ON l.site_id = s.site_id
WHERE t.home_changed IS NULL AND t.subscription_id = s.id AND s.last_parsed_at IS NULL
  AND (l.latitude IS NULL OR l.longitude IS NULL OR t.created_at <= l.location_set_at);

UPDATE public."SiteCalendarTripForecast" SET home_changed = false WHERE home_changed IS NULL;
ALTER TABLE public."SiteCalendarTripForecast"
  ALTER COLUMN home_changed SET DEFAULT false,
  ALTER COLUMN home_changed SET NOT NULL;

-- Cover writes from older servers during deployment too. Serialize with
-- replaceSiteTripForecasts before marking the rows it may have just inserted.
CREATE OR REPLACE FUNCTION public.mark_moved_calendar_trips()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.latitude IS NOT DISTINCT FROM OLD.latitude
                      AND NEW.longitude IS NOT DISTINCT FROM OLD.longitude THEN
    RETURN NEW;
  END IF;
  PERFORM id FROM public."SiteCalendarSubscription"
    WHERE site_id = NEW.site_id ORDER BY id FOR UPDATE;
  UPDATE public."SiteCalendarTripForecast" SET home_changed = true
    WHERE site_id = NEW.site_id AND NOT home_changed;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.mark_moved_calendar_trips() FROM PUBLIC;
CREATE OR REPLACE TRIGGER mark_moved_calendar_trips
AFTER INSERT OR UPDATE OF latitude, longitude ON public."SiteSolarLayout"
FOR EACH ROW EXECUTE FUNCTION public.mark_moved_calendar_trips();
COMMIT;
