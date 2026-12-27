-- Dry run only. No identifiers, credentials or membership changes.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL row_security = off;
SET LOCAL search_path = pg_catalog, public, pg_temp;

SELECT disposition, count(*) AS accounts, sum(systems) AS system_account_pairs
FROM legacy_cutoff_eligibility GROUP BY disposition ORDER BY disposition;
ROLLBACK;
