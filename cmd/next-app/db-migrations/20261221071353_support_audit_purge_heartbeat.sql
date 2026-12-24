-- Migration: support_audit_purge_heartbeat
-- Created at: 2026-12-21T13:13:53.444Z

BEGIN;

-- One timestamp, no customer records. The initial slot is a rollout baseline.
CREATE TABLE IF NOT EXISTS public."SupportAuditPurgeClock" (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    last_slot timestamptz NOT NULL
);
ALTER TABLE public."SupportAuditPurgeClock" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."SupportAuditPurgeClock" FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public."SupportAuditPurgeClock" TO service_role;
INSERT INTO public."SupportAuditPurgeClock" (last_slot)
VALUES (date_bin(interval '12 hours', now(), timestamptz '2000-01-01 08:21 UTC'))
ON CONFLICT DO NOTHING;

COMMIT;
