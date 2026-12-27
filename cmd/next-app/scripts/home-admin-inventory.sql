-- Aggregate only. Each Home counts once, including a shared Home.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='2s';
SET LOCAL row_security=off;
SET LOCAL search_path=pg_catalog,public,pg_temp;
SELECT coalesce(v.disposition,'hold_parent') AS disposition,
       count(DISTINCT h.id) AS homes,
       count(v.fingerprint) AS reviewable_members
FROM public."Home" h LEFT JOIN public.home_admin_review v ON v.home_id=h.id
GROUP BY 1 ORDER BY 1;
ROLLBACK;
