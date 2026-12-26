-- Migration: mirror_system_connections
-- Created at: 2026-12-26T04:45:17.747Z
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Block legacy writers between the snapshot and trigger installation. Reads stay
-- on SiteMember. The existing account-held Tesla grant remains on User.
LOCK TABLE public."Site", public."SiteMember" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS public."SystemConnection" (
    energy_system_id text NOT NULL,
    account_id text NOT NULL,
    provider text NOT NULL DEFAULT 'tesla' CHECK (provider = 'tesla'),
    resource_id text NOT NULL,
    last_seen_at timestamptz NOT NULL,
    commands_denied_at timestamptz,
    access_suspended_at timestamptz,
    PRIMARY KEY (energy_system_id, account_id),
    UNIQUE (provider, resource_id),
    -- During the mirror phase, membership owns the mapping. A merge can
    -- move the key before the AFTER trigger updates this row.
    FOREIGN KEY (energy_system_id, account_id)
        REFERENCES public."SiteMember"(site_id, user_id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE public."SystemConnection" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."SystemConnection" FROM PUBLIC, anon, authenticated;
GRANT ALL ON public."SystemConnection" TO service_role;

INSERT INTO public."SystemConnection" (energy_system_id, account_id, resource_id,
    last_seen_at, commands_denied_at, access_suspended_at)
SELECT site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at,
       commands_denied_at, access_suspended_at
FROM public."SiteMember"
ON CONFLICT (energy_system_id, account_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.mirror_tesla_system_connection() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO public."SystemConnection" (energy_system_id, account_id, resource_id,
            last_seen_at, commands_denied_at, access_suspended_at)
        VALUES (NEW.site_id, NEW.user_id, NEW.tesla_energy_site_id,
            NEW.last_seen_in_tesla_at, NEW.commands_denied_at, NEW.access_suspended_at);
    ELSE
        UPDATE public."SystemConnection"
        SET energy_system_id = NEW.site_id, account_id = NEW.user_id,
            resource_id = NEW.tesla_energy_site_id, last_seen_at = NEW.last_seen_in_tesla_at,
            commands_denied_at = NEW.commands_denied_at, access_suspended_at = NEW.access_suspended_at
        WHERE energy_system_id = OLD.site_id AND account_id = OLD.user_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Missing Tesla system connection mirror';
        END IF;
    END IF;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mirror_tesla_system_connection() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS mirror_tesla_system_connection ON public."SiteMember";
CREATE TRIGGER mirror_tesla_system_connection AFTER INSERT OR UPDATE ON public."SiteMember"
    FOR EACH ROW EXECUTE FUNCTION public.mirror_tesla_system_connection();

-- Reuse the existing selector. SiteMember's FK clears it on departure.
-- Check the mirror after cascades and transaction-local selection changes.
ALTER TABLE public."Site" DROP CONSTRAINT IF EXISTS site_selected_system_connection,
    ADD CONSTRAINT site_selected_system_connection
        FOREIGN KEY (id, tesla_connection_user_id)
        REFERENCES public."SystemConnection"(energy_system_id, account_id)
        DEFERRABLE INITIALLY DEFERRED;
COMMIT;
