-- Pre-deploy tickets without an identity cannot be redeemed. Plain logins and
-- folds start fresh sessions, so their handoff has no continuing identity.
ALTER TABLE "MobileConnectTicket"
    ADD COLUMN IF NOT EXISTS session_id text,
    ADD COLUMN IF NOT EXISTS original_iat bigint;
ALTER TABLE "MobileLoginHandoff"
    ADD COLUMN IF NOT EXISTS session_id text,
    ADD COLUMN IF NOT EXISTS original_iat bigint;
