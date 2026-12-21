-- Provisioned outside the restored schema only on a fresh, isolated target.
-- CI must run this before any reset and again inside the restore transaction.
\set ON_ERROR_STOP on
\ir assert-dev-database.sql
DO $$
BEGIN
    IF (SELECT count(*) FROM pwusage_env.environment) <> 1
       OR (SELECT count(*) FROM pwusage_env.copy_scope) <> 1
       OR NOT EXISTS (
           SELECT FROM pwusage_env.copy_scope
           WHERE purpose = 'migration' AND created_at <= clock_timestamp()
             AND created_at > clock_timestamp() - interval '168 hours'
       ) THEN
        RAISE EXCEPTION 'Missing, ambiguous or expired isolated migration scope';
    END IF;
END
$$;
