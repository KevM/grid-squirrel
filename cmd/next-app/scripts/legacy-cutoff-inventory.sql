-- Dry run only. No identifiers, credentials or membership changes.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL row_security = off;
SET LOCAL search_path = pg_catalog, public, pg_temp;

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
), decisions AS (
    SELECT coalesce(f.systems,0) AS systems, CASE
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
    FROM "User" a LEFT JOIN facts f ON f.account_id=a.id
)
SELECT disposition, count(*) AS accounts, sum(systems) AS system_account_pairs
FROM decisions GROUP BY disposition ORDER BY disposition;
ROLLBACK;
