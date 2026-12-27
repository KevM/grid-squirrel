-- Migration: legacy_onboarding_cutoff
-- Created at: 2026-12-27T05:55:09.231Z

BEGIN;
SET LOCAL search_path = public, pg_temp;

-- Keep a permanent seal even after the last participating account is erased.
CREATE TABLE IF NOT EXISTS "LegacyCutoff" (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    frozen_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS "LegacyCutoffAccount" (
    account_id text PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,
    cutoff boolean NOT NULL DEFAULT true REFERENCES "LegacyCutoff"(singleton),
    credential_generation integer NOT NULL
);
CREATE TABLE IF NOT EXISTS "LegacyCutoffSystem" (
    energy_system_id text PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
    account_id text NOT NULL REFERENCES "LegacyCutoffAccount"(account_id) ON DELETE CASCADE,
    utility_service_id uuid NOT NULL
);
CREATE INDEX IF NOT EXISTS legacy_cutoff_system_account ON "LegacyCutoffSystem"(account_id);

ALTER TABLE "LegacyCutoff" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LegacyCutoffAccount" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LegacyCutoffSystem" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "LegacyCutoff", "LegacyCutoffAccount", "LegacyCutoffSystem" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "LegacyCutoff", "LegacyCutoffAccount", "LegacyCutoffSystem" TO service_role;

CREATE OR REPLACE VIEW legacy_cutoff_eligibility WITH (security_invoker=true) AS
-- Start from accounts, including those with no mapping. Look across every
-- membership before deciding whether any of the account's systems can qualify.
WITH systems AS (
    SELECT s.id, s.user_id, s.tesla_connection_user_id, s.tesla_hardware_id, u.home_id
    FROM "Site" s LEFT JOIN "UtilityService" u ON u.id=s.utility_service_id
), links AS (
    SELECT user_id AS account_id, site_id FROM "SiteMember"
    UNION SELECT account_id, energy_system_id FROM "SystemConnection"
    UNION SELECT user_id, id FROM systems WHERE user_id IS NOT NULL
    UNION SELECT tesla_connection_user_id, id FROM systems WHERE tesla_connection_user_id IS NOT NULL
    UNION SELECT h.account_id, s.id FROM "HomeMembership" h LEFT JOIN systems s USING (home_id)
), facts AS (
    SELECT l.account_id, count(l.site_id) AS systems,
        bool_or(h.basis='explicit') AS explicit_member,
        bool_or(h.verified_until > now()) AS current_proof,
        bool_or(m.access_suspended_at IS NOT NULL OR h.suspended_at IS NOT NULL) AS suspended,
        bool_or(m.user_id IS NULL OR h.basis IS DISTINCT FROM 'tesla' OR h.verified_until IS NULL
            OR h.verified_until IS DISTINCT FROM m.last_seen_in_tesla_at + interval '48 hours'
            OR c.commands_denied_at IS DISTINCT FROM m.commands_denied_at
            OR c.resource_id IS DISTINCT FROM m.tesla_energy_site_id
            OR c.access_suspended_at IS DISTINCT FROM m.access_suspended_at
            OR c.last_seen_at IS DISTINCT FROM m.last_seen_in_tesla_at
            OR s.user_id IS DISTINCT FROM l.account_id
            OR s.tesla_connection_user_id IS DISTINCT FROM l.account_id) AS inconsistent,
        bool_or(nullif(btrim(s.tesla_hardware_id),'') IS NULL) AS unknown_hardware,
        bool_or(EXISTS (SELECT FROM "SiteMember" other
                         WHERE other.site_id=s.id AND other.user_id<>l.account_id)
             OR EXISTS (SELECT FROM "HomeMembership" other
                         WHERE other.home_id=s.home_id AND other.account_id<>l.account_id)
             OR EXISTS (SELECT FROM systems other
                         WHERE other.id<>s.id AND other.tesla_hardware_id=s.tesla_hardware_id)) AS shared,
        bool_or(EXISTS (SELECT FROM "BatteryHold" b WHERE b.site_id=s.id
                         AND (b.status='active' OR b.verify_due_at IS NOT NULL))
             OR EXISTS (SELECT FROM "BatteryHoldStartClaim" b WHERE b.expires_at>now()
                         AND b.claim_key IN ('site:' || s.id, s.tesla_hardware_id))) AS battery_pending,
        bool_or(EXISTS (SELECT FROM "ArchiveErasure" e WHERE e.verified_at IS NULL AND (
            e.site_id IN (s.id,m.tesla_energy_site_id)
            OR e.hardware_digest=sha256(convert_to(btrim(s.tesla_hardware_id),'UTF8'))
            OR sha256(convert_to(s.id,'UTF8'))=ANY(e.alias_digests)
            OR sha256(convert_to(m.tesla_energy_site_id,'UTF8'))=ANY(e.alias_digests)))) AS erasure_pending
    FROM links l LEFT JOIN systems s ON s.id=l.site_id
    LEFT JOIN "SiteMember" m ON m.site_id=l.site_id AND m.user_id=l.account_id
    LEFT JOIN "SystemConnection" c ON c.energy_system_id=l.site_id AND c.account_id=l.account_id
    LEFT JOIN "HomeMembership" h ON h.home_id=s.home_id AND h.account_id=l.account_id
    GROUP BY l.account_id
)
    SELECT a.id AS account_id, coalesce(f.systems,0) AS systems, CASE
        WHEN a.is_active IS NOT TRUE THEN 'exclude_inactive'
        WHEN f.explicit_member THEN 'exclude_explicit'
        WHEN a.tesla_disconnected_at IS NOT NULL THEN 'exclude_intentional_disconnect'
        WHEN a.auth_status IS DISTINCT FROM 'revoked'
          OR a.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
          OR a.auth_lost_at IS NULL OR a.auth_lost_at>now()
          OR a.auth_lost_at<=a.auth_restored_at THEN 'exclude_no_confirmed_loss'
        WHEN f.current_proof THEN 'exclude_current_proof'
        WHEN f.suspended OR EXISTS (SELECT FROM "HomeMembershipRemoval" r WHERE r.account_id=a.id)
            THEN 'review_access_decision'
        WHEN f.account_id IS NULL THEN 'exclude_no_links'
        WHEN f.battery_pending THEN 'review_battery'
        WHEN f.erasure_pending THEN 'review_erasure'
        WHEN f.shared THEN 'review_shared'
        WHEN f.inconsistent THEN 'review_links'
        WHEN f.unknown_hardware THEN 'review_hardware'
        ELSE 'candidate'
    END AS disposition
    FROM "User" a LEFT JOIN facts f ON f.account_id=a.id;

-- Bind approval to exact candidate mappings, not just counts. No raw identifiers
-- or credentials need to leave the database during review.
CREATE OR REPLACE VIEW legacy_cutoff_review WITH (security_invoker=true) AS
SELECT count(DISTINCT e.account_id) AS accounts, count(*) AS systems,
    encode(sha256(convert_to(jsonb_agg(jsonb_build_array(
        e.account_id, a.tesla_credential_generation, extract(epoch FROM a.auth_lost_at),
        m.site_id, m.tesla_energy_site_id, s.tesla_hardware_id, s.utility_service_id, u.home_id
    ) ORDER BY e.account_id COLLATE "C", m.site_id COLLATE "C")::text, 'UTF8')), 'hex') AS fingerprint
FROM legacy_cutoff_eligibility e
JOIN "User" a ON a.id=e.account_id
JOIN "SiteMember" m ON m.user_id=e.account_id
JOIN "Site" s ON s.id=m.site_id
JOIN "UtilityService" u ON u.id=s.utility_service_id
WHERE e.disposition='candidate';
REVOKE ALL ON legacy_cutoff_eligibility, legacy_cutoff_review FROM PUBLIC, anon, authenticated, service_role;

-- Operator only. Installing this function never selects a cohort or changes access.
CREATE OR REPLACE FUNCTION freeze_legacy_cutoff(expected_fingerprint text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '3s'
SET row_security = off
AS $$
DECLARE
    reviewed record;
BEGIN
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Cutoff requires read committed to see changes after locking';
    END IF;
    LOCK TABLE "LegacyCutoff" IN SHARE ROW EXCLUSIVE MODE;
    IF EXISTS (SELECT FROM "LegacyCutoff") THEN
        RAISE EXCEPTION 'Legacy cutoff already frozen' USING ERRCODE='GS011';
    END IF;

    -- Prevent inserts as well as updates while rechecking every eligibility input.
    LOCK TABLE "User", "Site", "UtilityService", "SiteMember", "SystemConnection",
        "HomeMembership", "HomeMembershipRemoval", "BatteryHold", "BatteryHoldStartClaim",
        "ArchiveErasure" IN SHARE MODE;
    SELECT * INTO STRICT reviewed FROM legacy_cutoff_review;
    IF reviewed.fingerprint IS NULL OR reviewed.fingerprint IS DISTINCT FROM expected_fingerprint THEN
        RAISE EXCEPTION 'Empty or changed legacy cohort. Review again.' USING ERRCODE='GS010';
    END IF;

    INSERT INTO "LegacyCutoff" DEFAULT VALUES;
    INSERT INTO "LegacyCutoffAccount"(account_id, credential_generation)
        SELECT a.id, a.tesla_credential_generation FROM legacy_cutoff_eligibility e
        JOIN "User" a ON a.id=e.account_id WHERE e.disposition='candidate';
    INSERT INTO "LegacyCutoffSystem"(energy_system_id, account_id, utility_service_id)
        SELECT s.id, m.user_id, s.utility_service_id FROM "LegacyCutoffAccount" c
        JOIN "SiteMember" m ON m.user_id=c.account_id JOIN "Site" s ON s.id=m.site_id;
    IF (SELECT count(*) FROM "LegacyCutoffAccount") <> reviewed.accounts
       OR (SELECT count(*) FROM "LegacyCutoffSystem") <> reviewed.systems THEN
        RAISE EXCEPTION 'Incomplete legacy snapshot';
    END IF;
END $$;
REVOKE ALL ON FUNCTION freeze_legacy_cutoff(text) FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
