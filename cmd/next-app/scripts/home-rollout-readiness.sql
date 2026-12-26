-- Aggregate evidence only. Run in a fresh psql session against migration scratch.
\set ON_ERROR_STOP on
\if :{?before_scrub}
\else
    \set before_scrub false
\endif
\pset null 'unknown'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL row_security = off;
SET LOCAL search_path = pg_catalog, public, pg_temp;
\ir assert-migration-copy.sql

-- A missing selection can be intentional. A dangling selection cannot.
SELECT count(*) AS systems,
       count(*) FILTER (WHERE u.id IS NULL OR h.id IS NULL) AS broken_parent_links,
       (SELECT count(*) FROM "UtilityService" x WHERE NOT EXISTS
           (SELECT FROM "Site" y WHERE y.utility_service_id=x.id)) AS unlinked_services,
       (SELECT count(*) FROM "Home" x WHERE NOT EXISTS
           (SELECT FROM "UtilityService" y WHERE y.home_id=x.id)) AS unlinked_homes,
       CASE WHEN :'before_scrub'::boolean THEN
           count(*) FILTER (WHERE s.tesla_connection_user_id IS NULL) END AS unselected,
       CASE WHEN :'before_scrub'::boolean THEN
           count(*) FILTER (WHERE s.tesla_connection_user_id IS NOT NULL AND c.account_id IS NULL) END AS broken_selections
FROM "Site" s LEFT JOIN "UtilityService" u ON u.id=s.utility_service_id
LEFT JOIN "Home" h ON h.id=u.home_id
LEFT JOIN "SystemConnection" c ON c.energy_system_id=s.id AND c.account_id=s.tesla_connection_user_id;

SELECT count(m.site_id) AS mappings, count(c.energy_system_id) AS connections,
       count(*) FILTER (WHERE c.energy_system_id IS NULL) AS missing_mirrors,
       count(*) FILTER (WHERE m.site_id IS NULL) AS extra_mirrors,
       count(*) FILTER (WHERE m.site_id IS NOT NULL AND c.energy_system_id IS NOT NULL AND
         (m.tesla_energy_site_id,m.last_seen_in_tesla_at,m.commands_denied_at,m.access_suspended_at)
         IS DISTINCT FROM (c.resource_id,c.last_seen_at,c.commands_denied_at,c.access_suspended_at)) AS changed_mirrors
FROM "SiteMember" m FULL JOIN "SystemConnection" c
ON (m.site_id,m.user_id)=(c.energy_system_id,c.account_id);

-- Like the comparison view, exclude session, archive and command gates.
-- Compat accepts mapped accounts without fresh proof but still honors Home decisions.
\if :before_scrub
WITH access AS (
    SELECT c.home_id, c.role, c.legacy_access, c.candidate_access IS TRUE AS home_access,
           (c.legacy_access AND h.suspended_at IS NULL AND r.account_id IS NULL)
           OR (c.basis IS NOT DISTINCT FROM 'explicit' AND c.candidate_access IS TRUE) AS compat_access
    FROM home_membership_comparison c
    LEFT JOIN "HomeMembership" h USING (home_id,account_id)
    LEFT JOIN "HomeMembershipRemoval" r USING (home_id,account_id)
)
SELECT count(*) AS system_accounts,
       count(*) FILTER (WHERE legacy_access AND NOT compat_access) AS compat_losses,
       count(*) FILTER (WHERE NOT legacy_access AND compat_access) AS compat_gains,
       count(*) FILTER (WHERE legacy_access AND NOT home_access) AS home_losses,
       count(*) FILTER (WHERE NOT legacy_access AND home_access) AS home_gains,
       (SELECT count(*) FROM "Home" h WHERE NOT EXISTS
           (SELECT FROM access a WHERE a.home_id=h.id AND a.role='admin' AND a.home_access)) AS homes_without_admin
FROM access;
\else
SELECT NULL::bigint AS system_accounts, NULL::bigint AS compat_losses, NULL::bigint AS compat_gains,
       NULL::bigint AS home_losses, NULL::bigint AS home_gains, NULL::bigint AS homes_without_admin;
\endif

SELECT count(*) AS cycles_checked,
       count(*) FILTER (WHERE (s.billing_start_day,s.billing_start_day_confirmed_at)
           IS DISTINCT FROM (u.billing_start_day,u.billing_start_day_confirmed_at)) AS cycle_differences
FROM "Site" s JOIN "UtilityService" u ON u.id=s.utility_service_id;

-- Both readers use the same immutable rows. Check that both keys select
-- the same set, including actual and reference spans and their tariff IDs.
WITH billing(kind,site_id,service_id,tariff_id) AS (
    SELECT 'versions',site_id,utility_service_id,id FROM "Tariff"
    UNION ALL SELECT 'actual',site_id,utility_service_id,tariff_id FROM "TariffEffectivePeriod"
    UNION ALL SELECT 'reference',site_id,utility_service_id,tariff_id FROM "TariffReferencePeriod"
    UNION ALL SELECT 'selections',site_id,utility_service_id,tariff_id FROM "TariffSelection"
    UNION ALL SELECT 'originals',site_id,utility_service_id,original_tariff_id FROM "TariffSelectionOriginal"
    UNION ALL SELECT 'verification',site_id,utility_service_id,tariff_id FROM "TariffSelectionVerification"
    UNION ALL SELECT 'sources',site_id,utility_service_id,tariff_id FROM "TariffUrdbSource"
    UNION ALL SELECT 'utilities',site_id,utility_service_id,NULL FROM "SiteUtility"
)
SELECT k.kind, count(b.kind) AS rows_checked,
       count(b.kind) FILTER (WHERE s.id IS NULL OR b.service_id IS DISTINCT FROM s.utility_service_id) AS owner_differences,
       count(b.kind) FILTER (WHERE b.tariff_id IS NOT NULL AND t.id IS NULL) AS invalid_tariff_links
FROM (VALUES ('versions'),('actual'),('reference'),('selections'),('originals'),('verification'),('sources'),('utilities')) k(kind)
LEFT JOIN billing b USING (kind)
LEFT JOIN "Site" s ON s.id=b.site_id
LEFT JOIN "Tariff" t ON t.id=b.tariff_id AND t.utility_service_id=b.service_id AND t.site_id=b.site_id
GROUP BY k.kind ORDER BY k.kind;
ROLLBACK;
