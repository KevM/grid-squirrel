-- Retire support access, including all grants, views and audit records.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
    IF to_regclass('cron.job') IS NOT NULL THEN
        IF EXISTS (SELECT FROM cron.job WHERE jobname = 'support-audit-purge-trigger') THEN
            PERFORM cron.unschedule('support-audit-purge-trigger');
        END IF;
    END IF;
END $$;

DROP TRIGGER IF EXISTS end_support_on_demotion ON public."User";
DROP TRIGGER IF EXISTS end_support_on_customer_deactivation ON public."User";
DROP TABLE IF EXISTS public."SupportAccessView", public."SupportAccessAudit",
    public."SupportAccessGrant", public."SupportAuditPurgeClock";
DROP FUNCTION IF EXISTS public.end_support_on_demotion(), public.end_support_on_customer_deactivation(),
    public.check_support_operator_on_insert(), public.check_support_customer_on_insert(),
    public.close_deleted_support_grant(), public.redact_support_audit(), public.purge_support_audits();
COMMIT;
