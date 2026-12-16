-- Migration: mobile_login_handoff_allow_no_sites
-- Created at: 2026-12-15T20:30:00.000Z

-- A handoff issued for a mobile Tesla connect may end on an account with no sites (for example an
-- empty account folded into a Tesla account that lost its Powerwall), where the web keeps the
-- session and shows its no-sites screen. The exchange accepts a zero-site handoff only when this
-- flag is set at creation; plain sign-ins keep the no-sites refusal. Rows written before this
-- deploy read as false (they expire within five minutes anyway).
-- No new table, so no RLS change: MobileLoginHandoff keeps its existing policy.
ALTER TABLE "MobileLoginHandoff" ADD COLUMN IF NOT EXISTS allow_no_sites BOOLEAN NOT NULL DEFAULT false;
