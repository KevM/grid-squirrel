/**
 * The SQL clauses that decide whether the history walk (backfill-history.ts) may run for a site.
 * findSites uses both; the pg_cron gate public.history_backfill_due() repeats them in its migration
 * (20261212181219_full_history_opt_in.sql), and history-backfill-gate.postgres.test.ts keeps them in step.
 */

/** The site has a timezone, a stored day with samples and a rate plan the walk can price. */
export function historyWalkDataSql(site = 's'): string {
    return `${site}.timezone IS NOT NULL
           AND EXISTS (SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id = ${site}.id AND a.status IS DISTINCT FROM 'empty')
           AND (EXISTS (SELECT 1 FROM "TariffEffectivePeriod" p WHERE p.site_id = ${site}.id)
                OR EXISTS (SELECT 1 FROM "Tariff" t WHERE t.site_id = ${site}.id AND t.is_current))`;
}

/** Walks start only when a member opted in, and a walk already under way continues without one. */
export function historyWalkOptedInSql(site = 's', backfill = 'b'): string {
    return `(${site}.history_opted_in_at IS NOT NULL OR ${backfill}.site_id IS NOT NULL)`;
}
