-- Only run on isolated migration scratch. The scrub clears every selection.
\set ON_ERROR_STOP on
\if :{?before_scrub}
\else
    \set before_scrub false
\endif
\pset null 'unknown'
BEGIN READ ONLY;
\ir assert-migration-copy.sql

WITH homes AS (
    SELECT s.id, s.created_by_user_id, s.tesla_connection_user_id,
           count(m.user_id) AS members,
           count(m.access_suspended_at) AS suspended,
           count(*) FILTER (WHERE m.user_id = s.created_by_user_id) AS creator_memberships,
           count(*) FILTER (WHERE m.user_id = s.tesla_connection_user_id) AS selected_memberships
    FROM public."Site" s
    LEFT JOIN public."SiteMember" m ON m.site_id = s.id
    GROUP BY s.id
), suppliers AS (
    SELECT tesla_connection_user_id FROM homes
    WHERE selected_memberships = 1
    GROUP BY tesla_connection_user_id HAVING count(*) > 1
)
SELECT count(*) AS homes,
       count(*) FILTER (WHERE members > 1) AS shared_homes,
       count(*) FILTER (WHERE created_by_user_id IS NULL) AS unknown_creators,
       count(*) FILTER (WHERE created_by_user_id IS NOT NULL AND creator_memberships = 0) AS departed_creators,
       coalesce(sum(suspended), 0) AS suspended_mappings,
       CASE WHEN :'before_scrub'::boolean THEN
           count(*) FILTER (WHERE tesla_connection_user_id IS NULL) END AS missing_selections,
       CASE WHEN :'before_scrub'::boolean THEN
           count(*) FILTER (WHERE tesla_connection_user_id IS NOT NULL AND selected_memberships = 0) END AS mismatched_selections,
       CASE WHEN :'before_scrub'::boolean THEN (SELECT count(*) FROM suppliers) END AS multi_home_accounts
FROM homes;
ROLLBACK;
