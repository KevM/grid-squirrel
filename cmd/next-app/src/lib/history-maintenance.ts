import type { Pool } from 'pg';
import { latestStoredSampleSql } from './latest-stored-sample-sql';
import { siteAuthLostSql, siteAuthRestoredSql, siteConnectionUserSql } from './site-outage-sql';

type HistoryDb = Pick<Pool, 'query'>;

export interface SiteHistoryOverview {
    id: string;
    name: string;
    timezone: string;
    installed: Date;
    owner_email: string | null;
    history_backfill_from: Date | null;
    history_migrated_at: Date | null;
    archived_days: number;
    first_archived_day: Date | null;
    last_archived_day: Date | null;
    last_energy_at: Date | null;
}

/** A site gap-heal checks, with its owner's last auth outage window. */
export type GapHealSite = { fresh_history_start?: Date | null; id: string; timezone: string; installed: Date; auth_lost_at: Date | null; auth_restored_at: Date | null };

/**
 * Sites in recent use or whose last auth outage ended recently, whose owner
 * can still call Tesla (active, has a
 * refresh token, not revoked), least recently imported first so a
 * time-bounded gap heal round-robins across runs. "In use" means a live
 * status refresh since `activeSinceMs`: only demand paths set it (web,
 * mobile, TRMNL markup, active battery holds), never the heal itself.
 * A restore since `restoredSinceMs` also qualifies an idle site, provided
 * the last recorded outage ended and the account is currently active.
 */
export async function getSitesForGapHeal(pool: HistoryDb, activeSinceMs: number, restoredSinceMs: number): Promise<GapHealSite[]> {
    const lost = siteAuthLostSql();
    const restored = siteAuthRestoredSql();
    const { rows } = await pool.query<GapHealSite>(`
        SELECT s.id, s.timezone, s.installed, s.fresh_history_start, ${lost} AS auth_lost_at, ${restored} AS auth_restored_at
        FROM "Site" s
        LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
        WHERE u.is_active = true
          AND u.refresh_token IS NOT NULL
          AND u.auth_status IS DISTINCT FROM 'revoked'
          AND (u.tesla_refresh_state = 'ready'
               -- An expired lease is a dead worker: healing reaches the
               -- refresh path that recovers it.
               OR (u.tesla_refresh_state = 'in_flight' AND u.refresh_lock_expires <= $3))
          AND (s.last_live_refresh_at >= $1
               OR (u.auth_status = 'active'
                   AND ${lost} IS NOT NULL
                   AND ${restored} > ${lost}
                   AND ${restored} >= to_timestamp($2::double precision / 1000)))
        ORDER BY s.last_import_at ASC NULLS FIRST, s.id
    `, [activeSinceMs, restoredSinceMs, Date.now()]);
    return rows;
}

/**
 * First site-local day worth backfilling from Tesla. `installed` is the
 * hardware install; the days before utility provisioning never have data.
 * Kept out of siteColumns: only history backfill reads it.
 */
export async function getHistoryBackfillFrom(pool: HistoryDb, siteId: string): Promise<Date | null> {
    const { rows } = await pool.query<{ history_backfill_from: Date | null }>(
        'SELECT history_backfill_from FROM "Site" WHERE id = $1',
        [siteId]
    );
    return rows[0]?.history_backfill_from ?? null;
}

export async function setHistoryBackfillFrom(pool: HistoryDb, siteId: string, from: Date): Promise<void> {
    await pool.query(`
        UPDATE "Site"
        SET history_backfill_from = $2
        WHERE id = $1 AND (history_backfill_from IS NULL OR history_backfill_from < $2)
    `, [siteId, from]);
}

/** Stamped by scripts/migrate-site-history.ts after a complete --apply run. */
export async function setHistoryMigratedAt(pool: HistoryDb, siteId: string, at: Date): Promise<void> {
    await pool.query('UPDATE "Site" SET history_migrated_at = $2 WHERE id = $1', [siteId, at]);
}

/**
 * Admin view of each site's history migration: owner, migration marker,
 * compact-archive coverage and latest energy sample. Ordered as the
 * migration's work queue: unmigrated sites with data in the last 7 days
 * first, then unmigrated sites gone quiet, then migrated sites; oldest
 * install first within each group. The archive aggregate reads only the
 * (site_id, day_start) primary key, never the archive payloads; the latest
 * sample (raw rows or day records) is two index lookups per site.
 */
export async function getHistoryOverview(pool: HistoryDb): Promise<SiteHistoryOverview[]> {
    const { rows } = await pool.query<SiteHistoryOverview>(`
        SELECT s.id, s.name, s.timezone, s.installed, COALESCE(u.email, u.tesla_email) AS owner_email,
            s.history_backfill_from, s.history_migrated_at,
            COALESCE(a.archived_days, 0)::int AS archived_days,
            a.first_archived_day, a.last_archived_day, e.last_energy_at
        FROM "Site" s
        LEFT JOIN "User" u ON u.id = s.tesla_connection_user_id
        LEFT JOIN (
            SELECT site_id, count(*) AS archived_days,
                min(day_start) AS first_archived_day, max(day_start) AS last_archived_day
            FROM "EnergyDayArchive" WHERE status IS DISTINCT FROM 'empty' GROUP BY site_id
        ) a ON a.site_id = s.id
        LEFT JOIN LATERAL (SELECT ${latestStoredSampleSql('s.id')} AS last_energy_at) e ON true
        ORDER BY s.history_migrated_at IS NOT NULL,
            (e.last_energy_at >= now() - interval '7 days') IS NOT TRUE,
            s.installed ASC, s.id
    `);
    return rows;
}

export async function setUserHistoryRetryAfter(pool: HistoryDb, userId: string, retryAt: Date): Promise<void> {
  await pool.query(
    `UPDATE "User"
     SET tesla_history_retry_after = GREATEST(COALESCE(tesla_history_retry_after, $2::timestamptz), $2::timestamptz)
     WHERE id = $1`,
    [userId, retryAt],
  );
}

// Onboarding uses the transaction clock. Backfill pins its selection to the pass start.
export function historyRetryDueSql(now: 'now()' | '$1') {
    return `(u.tesla_history_retry_after IS NULL OR u.tesla_history_retry_after <= ${now})`;
}
