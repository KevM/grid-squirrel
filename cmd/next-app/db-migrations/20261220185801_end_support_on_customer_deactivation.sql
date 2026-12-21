-- Migration: end_support_on_customer_deactivation
-- Created at: 2026-12-21T00:58:01.017Z

BEGIN;

-- The operator check remains in place. Also serialize consent with changes
-- to the granting customer's status, including while notification is pending.
CREATE OR REPLACE FUNCTION public.check_support_customer_on_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    PERFORM 1 FROM public."User" WHERE id = NEW.customer_id AND is_active FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER check_support_customer_on_insert
BEFORE INSERT ON public."SupportAccessGrant"
FOR EACH ROW EXECUTE FUNCTION public.check_support_customer_on_insert();

CREATE OR REPLACE FUNCTION public.end_support_on_customer_deactivation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    UPDATE public."SupportAccessGrant" SET revoked_at = clock_timestamp()
    WHERE customer_id = NEW.id AND revoked_at IS NULL AND expires_at > clock_timestamp();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER end_support_on_customer_deactivation
AFTER UPDATE OF is_active ON public."User"
FOR EACH ROW WHEN (OLD.is_active AND NEW.is_active IS NOT TRUE)
EXECUTE FUNCTION public.end_support_on_customer_deactivation();

UPDATE public."SupportAccessGrant" g SET revoked_at = clock_timestamp()
WHERE g.revoked_at IS NULL AND g.expires_at > clock_timestamp()
  AND NOT EXISTS (SELECT 1 FROM public."User" c WHERE c.id = g.customer_id AND c.is_active);

COMMIT;
