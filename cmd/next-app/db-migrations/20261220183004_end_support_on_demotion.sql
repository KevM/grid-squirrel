-- Migration: end_support_on_demotion
-- Created at: 2026-12-20T23:42:37.920Z

BEGIN;

-- Serialize consent with role changes. A foreign key's KEY SHARE lock alone
-- does not conflict with a concurrent update of the operator's roles.
CREATE OR REPLACE FUNCTION public.check_support_operator_on_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    PERFORM 1 FROM public."User"
    WHERE id = NEW.admin_id AND is_active AND 'admin' = ANY(roles)
    FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER check_support_operator_on_insert
BEFORE INSERT ON public."SupportAccessGrant"
FOR EACH ROW EXECUTE FUNCTION public.check_support_operator_on_insert();

-- Pending grants must also be fenced while the notification is in flight.
-- Started grants keep their original end time for the existing audit reconciler.
CREATE OR REPLACE FUNCTION public.end_support_on_demotion() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    UPDATE public."SupportAccessGrant" SET revoked_at = clock_timestamp()
    WHERE admin_id = NEW.id AND revoked_at IS NULL AND expires_at > clock_timestamp();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER end_support_on_demotion
AFTER UPDATE OF roles, is_active ON public."User"
FOR EACH ROW WHEN (
    (OLD.is_active AND NEW.is_active IS NOT TRUE)
    OR ('admin' = ANY(OLD.roles) AND ('admin' = ANY(NEW.roles)) IS NOT TRUE)
)
EXECUTE FUNCTION public.end_support_on_demotion();

-- Close outstanding grants for operators who already lost their role or were deactivated.
UPDATE public."SupportAccessGrant" g SET revoked_at = clock_timestamp()
WHERE g.revoked_at IS NULL AND g.expires_at > clock_timestamp()
  AND NOT EXISTS (SELECT 1 FROM public."User" u WHERE u.id = g.admin_id AND u.is_active AND 'admin' = ANY(u.roles));

COMMIT;
