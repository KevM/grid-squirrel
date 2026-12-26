-- Migration: provisional_home_utility_service
-- Created at: 2026-12-26T16:17:04.310Z
BEGIN;
SET LOCAL lock_timeout = '5s';

-- One private pair per Energy System until explicit grouping is supported.
-- No creator, membership or billing decisions are inferred from legacy data.
CREATE TABLE IF NOT EXISTS public."Home" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid()
);
CREATE TABLE IF NOT EXISTS public."UtilityService" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    home_id uuid NOT NULL UNIQUE REFERENCES public."Home"(id)
);
ALTER TABLE public."Home" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."UtilityService" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."Home", public."UtilityService" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."Home", public."UtilityService" TO service_role;

-- Serialize backfill with legacy imports. Only the new column is updated.
ALTER TABLE public."Site" ADD COLUMN IF NOT EXISTS utility_service_id uuid UNIQUE;
ALTER TABLE public."Site" ALTER COLUMN utility_service_id SET DEFAULT gen_random_uuid();

DO $$
DECLARE
    system_id text;
    new_home uuid;
    new_service uuid;
BEGIN
    FOR system_id IN SELECT id FROM public."Site" WHERE utility_service_id IS NULL LOOP
        INSERT INTO public."Home" DEFAULT VALUES RETURNING id INTO new_home;
        INSERT INTO public."UtilityService" (home_id) VALUES (new_home) RETURNING id INTO new_service;
        UPDATE public."Site" SET utility_service_id = new_service WHERE id = system_id;
    END LOOP;
END $$;
ALTER TABLE public."Site" ALTER COLUMN utility_service_id SET NOT NULL;
ALTER TABLE public."Site" DROP CONSTRAINT IF EXISTS site_utility_service_fk,
    ADD CONSTRAINT site_utility_service_fk FOREIGN KEY (utility_service_id)
    REFERENCES public."UtilityService"(id) DEFERRABLE INITIALLY DEFERRED;

-- AFTER INSERT runs only for the winner of an upsert. A BEFORE INSERT
-- trigger would leak parents on every ON CONFLICT refresh.
CREATE OR REPLACE FUNCTION public.provisional_system_parents() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    parent_id uuid;
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO public."Home" DEFAULT VALUES RETURNING id INTO parent_id;
        INSERT INTO public."UtilityService" (id, home_id) VALUES (NEW.utility_service_id, parent_id);
    ELSIF TG_OP = 'DELETE' THEN
        DELETE FROM public."UtilityService" WHERE id = OLD.utility_service_id RETURNING home_id INTO parent_id;
        DELETE FROM public."Home" WHERE id = parent_id;
    ELSIF OLD.utility_service_id IS DISTINCT FROM NEW.utility_service_id THEN
        RAISE EXCEPTION 'Reassigning a provisional Utility Service is disabled';
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.provisional_system_parents() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS provisional_system_parents ON public."Site";
CREATE TRIGGER provisional_system_parents
    AFTER INSERT OR DELETE OR UPDATE OF utility_service_id ON public."Site"
    FOR EACH ROW EXECUTE FUNCTION public.provisional_system_parents();
COMMIT;
