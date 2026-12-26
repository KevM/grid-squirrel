-- Migration: utility_service_billing
-- Created at: 2026-12-26T17:25:56.933Z
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Site is still the single write path for cycle changes. The provisional
-- one-system-per-service constraint makes this backfill unambiguous.
LOCK TABLE public."Site" IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE public."UtilityService"
    ADD COLUMN IF NOT EXISTS billing_start_day integer,
    ADD COLUMN IF NOT EXISTS billing_start_day_confirmed_at timestamptz;
UPDATE public."UtilityService" u SET billing_start_day=s.billing_start_day,
    billing_start_day_confirmed_at=s.billing_start_day_confirmed_at
FROM public."Site" s WHERE s.utility_service_id=u.id
    AND (u.billing_start_day, u.billing_start_day_confirmed_at)
        IS DISTINCT FROM (s.billing_start_day, s.billing_start_day_confirmed_at);

CREATE OR REPLACE FUNCTION public.sync_service_billing_cycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    UPDATE public."UtilityService" SET billing_start_day=NEW.billing_start_day,
        billing_start_day_confirmed_at=NEW.billing_start_day_confirmed_at
    WHERE id=NEW.utility_service_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing billing service'; END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sync_service_billing_cycle() FROM PUBLIC, anon, authenticated;
-- AFTER INSERT runs after provisional_system_parents by trigger name.
DROP TRIGGER IF EXISTS sync_service_billing_cycle ON public."Site";
CREATE TRIGGER sync_service_billing_cycle
    AFTER INSERT OR UPDATE OF billing_start_day, billing_start_day_confirmed_at ON public."Site"
    FOR EACH ROW EXECUTE FUNCTION public.sync_service_billing_cycle();

-- Keep legacy site keys and immutable version ids. New and old writers use
-- the same rows. The composite FKs also check explicitly supplied service ids.
CREATE UNIQUE INDEX IF NOT EXISTS site_billing_owner ON public."Site"(id, utility_service_id);
CREATE OR REPLACE FUNCTION public.assign_billing_service() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (OLD.site_id, OLD.utility_service_id)
        IS DISTINCT FROM (NEW.site_id, NEW.utility_service_id) THEN
        RAISE EXCEPTION 'Moving billing history between services is disabled';
    END IF;
    IF NEW.utility_service_id IS NULL THEN
        SELECT utility_service_id INTO STRICT NEW.utility_service_id FROM public."Site" WHERE id=NEW.site_id;
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.assign_billing_service() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
    relation_name text;
    link record;
BEGIN
    FOREACH relation_name IN ARRAY ARRAY['Tariff','TariffSelection','TariffEffectivePeriod',
        'TariffReferencePeriod','TariffSelectionOriginal','TariffSelectionVerification',
        'SiteUtility','TariffUrdbSource'] LOOP
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS utility_service_id uuid', relation_name);
        EXECUTE format('UPDATE public.%I b SET utility_service_id=s.utility_service_id
            FROM public."Site" s WHERE b.site_id=s.id AND b.utility_service_id IS NULL', relation_name);
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN utility_service_id SET NOT NULL,
            DROP CONSTRAINT IF EXISTS billing_owner,
            ADD CONSTRAINT billing_owner FOREIGN KEY (site_id, utility_service_id)
            REFERENCES public."Site"(id, utility_service_id) DEFERRABLE INITIALLY DEFERRED', relation_name);
        EXECUTE format('DROP TRIGGER IF EXISTS assign_billing_service ON public.%I', relation_name);
        EXECUTE format('CREATE TRIGGER assign_billing_service BEFORE INSERT OR UPDATE OF site_id, utility_service_id
            ON public.%I FOR EACH ROW EXECUTE FUNCTION public.assign_billing_service()', relation_name);
    END LOOP;

    CREATE UNIQUE INDEX IF NOT EXISTS tariff_service_version ON public."Tariff"(utility_service_id,id);
    CREATE UNIQUE INDEX IF NOT EXISTS tariff_service_selection ON public."TariffSelection"(utility_service_id,id);
    -- Prevent a valid local period from referring to another service's plan
    -- or provenance. Existing single-column FKs retain their deletion actions.
    FOR link IN SELECT * FROM (VALUES
        ('TariffEffectivePeriod','tariff_id','Tariff'),
        ('TariffReferencePeriod','tariff_id','Tariff'),
        ('TariffSelection','tariff_id','Tariff'),
        ('TariffSelectionOriginal','original_tariff_id','Tariff'),
        ('TariffSelectionVerification','tariff_id','Tariff'),
        ('TariffUrdbSource','tariff_id','Tariff'),
        ('TariffEffectivePeriod','selection_id','TariffSelection'),
        ('TariffReferencePeriod','selection_id','TariffSelection'),
        ('TariffSelectionOriginal','selection_id','TariffSelection'),
        ('TariffSelectionOriginal','original_selection_id','TariffSelection'),
        ('TariffSelectionVerification','selection_id','TariffSelection'),
        ('TariffSelection','restored_from_selection_id','TariffSelection')
    ) AS links(child, column_name, parent) LOOP
        EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I,
            ADD CONSTRAINT %I FOREIGN KEY (utility_service_id, %I)
            REFERENCES public.%I(utility_service_id,id) DEFERRABLE INITIALLY DEFERRED',
            link.child, 'service_' || link.column_name, 'service_' || link.column_name, link.column_name, link.parent);
    END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS tariff_service_actual_dates ON public."TariffEffectivePeriod"(utility_service_id,effective_from,effective_to);
CREATE INDEX IF NOT EXISTS tariff_service_reference_dates ON public."TariffReferencePeriod"(utility_service_id,effective_from,effective_to);
COMMIT;
