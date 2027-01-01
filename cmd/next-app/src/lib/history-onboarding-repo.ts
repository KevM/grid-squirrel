import { pool } from './db';
import { formatSiteDate } from './date-utils';
import { siteConnectionUserSql } from './site-outage-sql';
import { usableTeslaConnectionSql } from './tesla-refresh-outcome';
import type {
  OnboardingPauseReason, SaveOnboardingProgressInput, SiteHistoryOnboardingRow, StoredHistorySummary,
} from '@/features/solar/contracts/history-onboarding';
import { mapRow, toNullableDate, type RawOnboardingRow } from './history-onboarding-row';

// The interactive caller checks backoff before requesting a specific site.
// Cron also checks deadlines and connection health inside its selection query.
const claimable = "(o.status = 'active' OR (o.status = 'running' AND o.lock_expires_at < now()))";

const resumePaused = `status = 'active',
           pause_reason = NULL,
           failures = 0,
           next_attempt_at = NULL,
           wait_reason = NULL,
           updated_at = now()`;

export class HistoryOnboardingRepo {
  async getBySiteId(siteId: string): Promise<SiteHistoryOnboardingRow | null> {
    const res = await pool.query<RawOnboardingRow>(
      'SELECT * FROM "SiteHistoryOnboarding" WHERE site_id = $1',
      [siteId],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async ensureActive(siteId: string, checkedUntil: string): Promise<SiteHistoryOnboardingRow> {
    await pool.query(
      `INSERT INTO "SiteHistoryOnboarding" (site_id, status, checked_until, oldest_checked)
       VALUES ($1, 'active', $2::date, $2::date)
       ON CONFLICT (site_id) DO NOTHING`,
      [siteId, checkedUntil],
    );
    const row = await this.getBySiteId(siteId);
    if (!row) throw new Error(`Failed to ensure SiteHistoryOnboarding row for ${siteId}`);
    return row;
  }

  async restart(siteId: string, checkedUntil: string): Promise<SiteHistoryOnboardingRow> {
    const res = await pool.query<RawOnboardingRow>(
      `INSERT INTO "SiteHistoryOnboarding" (site_id, status, checked_until, oldest_checked)
       VALUES ($1, 'active', $2::date, $2::date)
       ON CONFLICT (site_id) DO UPDATE SET
         status = 'active',
         pause_reason = NULL,
         finish_reason = NULL,
         checked_until = EXCLUDED.checked_until,
         oldest_checked = EXCLUDED.oldest_checked,
         history_start = NULL,
         last_assessed_checked_days = 0,
         detected_targets = NULL,
         sorted_checked_days = NULL,
         producing_days = NULL,
         clear_days = NULL,
         last_outlook = NULL,
         days_with_data = 0,
         day_ledger_first_day = NULL,
         day_ledger_types = '',
         checkpoint_ran_at = NULL,
         checkpoint_azimuth_range_90 = NULL,
         failures = 0,
         next_attempt_at = NULL,
         wait_reason = NULL,
         lock_id = NULL,
         lock_expires_at = NULL,
         updated_at = now()
       RETURNING *`,
      [siteId, checkedUntil],
    );
    return mapRow(res.rows[0]);
  }

  async claimLease(siteId: string, lockId: string, leaseSeconds: number): Promise<SiteHistoryOnboardingRow | null> {
    const res = await pool.query<RawOnboardingRow>(
      `UPDATE "SiteHistoryOnboarding" o
       SET status = 'running',
           lock_id = $2,
           lock_expires_at = now() + make_interval(secs => $3),
           updated_at = now()
       WHERE site_id = $1
         AND ${claimable}
       RETURNING *`,
      [siteId, lockId, leaseSeconds],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async claimNextDue(
    lockId: string,
    leaseSeconds: number,
    limit: number,
  ): Promise<Array<SiteHistoryOnboardingRow & { connectionUserId: string }>> {
    const connUserSql = siteConnectionUserSql();
    const res = await pool.query<RawOnboardingRow & { connection_user_id: string }>(
      `WITH candidate AS (
         SELECT o.site_id, ${connUserSql} AS connection_user_id
         FROM "SiteHistoryOnboarding" o
         JOIN "Site" s ON s.id = o.site_id
         JOIN "User" u ON u.id = ${connUserSql}
         WHERE ${claimable}
           AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now())
           AND ${usableTeslaConnectionSql()}
           AND (u.tesla_history_retry_after IS NULL OR u.tesla_history_retry_after <= now())
         ORDER BY o.next_attempt_at NULLS FIRST, o.updated_at ASC
         LIMIT $3
         FOR UPDATE OF o SKIP LOCKED
       ),
       claimed AS (
         UPDATE "SiteHistoryOnboarding" o
         SET status = 'running',
             lock_id = $1,
             lock_expires_at = now() + make_interval(secs => $2),
             updated_at = now()
         FROM candidate c
         WHERE o.site_id = c.site_id
         RETURNING o.*, c.connection_user_id
       )
       SELECT * FROM claimed`,
      [lockId, leaseSeconds, limit],
    );
    return res.rows.map(row => ({
      ...mapRow(row),
      connectionUserId: row.connection_user_id,
    }));
  }

  async saveProgress(
    siteId: string,
    lockId: string,
    update: SaveOnboardingProgressInput,
  ): Promise<SiteHistoryOnboardingRow | null> {
    const res = await pool.query<RawOnboardingRow>(
      `UPDATE "SiteHistoryOnboarding"
       SET status = $3,
           pause_reason = NULL,
           finish_reason = $4,
           oldest_checked = $5::date,
           history_start = $6::date,
           last_assessed_checked_days = $7,
           detected_targets = $8,
           sorted_checked_days = $9,
           producing_days = $10,
           clear_days = $11,
           last_outlook = $12,
           days_with_data = $13,
           day_ledger_first_day = $14::date,
           day_ledger_types = $15,
           checkpoint_ran_at = $16,
           checkpoint_azimuth_range_90 = $17::jsonb,
           failures = $18,
           next_attempt_at = $19,
           wait_reason = $20,
           lock_id = NULL,
           lock_expires_at = NULL,
           updated_at = now()
       WHERE site_id = $1 AND lock_id = $2
       RETURNING *`,
      [
        siteId,
        lockId,
        update.status,
        update.status === 'finished' ? (update.finishReason ?? null) : null,
        update.oldestChecked,
        update.historyStart,
        update.lastAssessedCheckedDays,
        update.detectedTargets,
        update.sortedCheckedDays,
        update.producingDays,
        update.clearDays,
        update.lastOutlook,
        update.daysWithData,
        update.dayLedgerFirstDay,
        update.dayLedgerTypes,
        update.checkpointRanAt,
        update.checkpointAzimuthRange90 ? JSON.stringify(update.checkpointAzimuthRange90) : null,
        update.failures,
        update.nextAttemptAt,
        update.waitReason,
      ],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async pauseForAuth(
    siteId: string,
    lockId: string,
    reason: OnboardingPauseReason,
  ): Promise<SiteHistoryOnboardingRow | null> {
    const res = await pool.query<RawOnboardingRow>(
      `UPDATE "SiteHistoryOnboarding"
       SET status = 'paused',
           pause_reason = $3,
           lock_id = NULL,
           lock_expires_at = NULL,
           updated_at = now()
       WHERE site_id = $1 AND lock_id = $2
       RETURNING *`,
      [siteId, lockId, reason],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async resumePausedForUser(userId: string): Promise<number> {
    const connUserSql = siteConnectionUserSql();
    const res = await pool.query(
      `UPDATE "SiteHistoryOnboarding" o
       SET ${resumePaused}
       FROM "Site" s
       WHERE o.site_id = s.id
         AND ${connUserSql} = $1
         AND o.status = 'paused'`,
      [userId],
    );
    return res.rowCount ?? 0;
  }

  async resumePausedForSite(siteId: string): Promise<number> {
    const res = await pool.query(
      `UPDATE "SiteHistoryOnboarding"
       SET ${resumePaused}
       WHERE site_id = $1 AND status = 'paused'`,
      [siteId],
    );
    return res.rowCount ?? 0;
  }

  /**
   * Restarts detection after the site location is saved. Finished rows that
   * stopped for want of a location always resume. When the save cleared the
   * detected layout (the coordinates changed), finished rows that found a layout
   * resume too, and every row, finished or not, resets its detection checkpoints,
   * because the day classification used the old coordinates. Unfinished rows keep
   * their status and retry backoff. The checked history range is always kept, so
   * the next step reassesses stored days without re-fetching them from Tesla. (A
   * step already running may still save checkpoints from the old coordinates.)
   */
  async reactivateForLocationChange(
    siteId: string,
    { layoutCleared }: { layoutCleared: boolean },
  ): Promise<boolean> {
    const res = await pool.query(
      `UPDATE "SiteHistoryOnboarding"
       SET status = CASE WHEN status = 'finished' THEN 'active' ELSE status END,
           finish_reason = CASE WHEN status = 'finished' THEN NULL ELSE finish_reason END,
           failures = CASE WHEN status = 'finished' THEN 0 ELSE failures END,
           next_attempt_at = CASE WHEN status = 'finished' THEN NULL ELSE next_attempt_at END,
           wait_reason = CASE WHEN status = 'finished' THEN NULL ELSE wait_reason END,
           last_assessed_checked_days = CASE WHEN $2 THEN 0 ELSE last_assessed_checked_days END,
           detected_targets = CASE WHEN $2 THEN NULL ELSE detected_targets END,
           sorted_checked_days = CASE WHEN $2 THEN NULL ELSE sorted_checked_days END,
           producing_days = CASE WHEN $2 THEN NULL ELSE producing_days END,
           clear_days = CASE WHEN $2 THEN NULL ELSE clear_days END,
           last_outlook = CASE WHEN $2 THEN NULL ELSE last_outlook END,
           day_ledger_first_day = CASE WHEN $2 THEN NULL ELSE day_ledger_first_day END,
           day_ledger_types = CASE WHEN $2 THEN '' ELSE day_ledger_types END,
           checkpoint_ran_at = CASE WHEN $2 THEN NULL ELSE checkpoint_ran_at END,
           checkpoint_azimuth_range_90 = CASE WHEN $2 THEN NULL ELSE checkpoint_azimuth_range_90 END,
           updated_at = now()
       WHERE site_id = $1
         AND (
           ($2 AND status <> 'finished')
           OR (
             status = 'finished'
             AND (
               finish_reason IN ('location_needed', 'detector_needs_other_action')
               OR ($2 AND finish_reason IN ('layout_found', 'layout_already_usable'))
             )
           )
         )`,
      [siteId, layoutCleared],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getUserHistoryRetryAfter(userId: string | null | undefined): Promise<Date | null> {
    if (!userId) return null;
    const res = await pool.query<{ tesla_history_retry_after: Date | string | null }>(
      'SELECT tesla_history_retry_after FROM "User" WHERE id = $1',
      [userId],
    );
    return toNullableDate(res.rows[0]?.tesla_history_retry_after);
  }

  async setUserHistoryRetryAfter(userId: string, retryAt: Date): Promise<void> {
    await pool.query(
      `UPDATE "User"
       SET tesla_history_retry_after = GREATEST(COALESCE(tesla_history_retry_after, $2::timestamptz), $2::timestamptz)
       WHERE id = $1`,
      [userId, retryAt],
    );
  }

  async getStoredHistorySummary(siteId: string, timeZone: string): Promise<StoredHistorySummary> {
    const res = await pool.query<{
      stored_days: number | string | null;
      earliest_day: Date | string | null;
      latest_day: Date | string | null;
    }>(
      `SELECT
         COUNT(*)::int AS stored_days,
         MIN(day_start) AS earliest_day,
         MAX(day_start) AS latest_day
       FROM "EnergyDayArchive"
       WHERE site_id = $1 AND status <> 'empty'`,
      [siteId],
    );
    const row = res.rows[0];
    const earliestDate = toNullableDate(row?.earliest_day);
    const latestDate = toNullableDate(row?.latest_day);
    return {
      storedDays: Number(row?.stored_days ?? 0),
      earliestDay: earliestDate ? formatSiteDate(earliestDate, timeZone) : null,
      latestDay: latestDate ? formatSiteDate(latestDate, timeZone) : null,
    };
  }
}
