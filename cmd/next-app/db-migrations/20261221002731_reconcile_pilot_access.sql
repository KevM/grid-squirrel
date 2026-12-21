-- Migration: reconcile_pilot_access
-- Created at: 2026-12-21T00:33:23.433Z

-- Earlier pilot builds recorded 183000 and 183004 without these safeguards.
-- Reconcile both without replaying calendar ownership changes.
BEGIN;

-- The retired management flow no longer consumes or expires its handoffs.
-- Leave the table for older deployments and dev-copy sanitization.
DO $$
BEGIN
    IF to_regclass('public."TrmnlManageHandoff"') IS NOT NULL THEN
        DELETE FROM public."TrmnlManageHandoff";
    END IF;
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
