import { pool } from '../db';
import { mapRow, type RawOnboardingRow } from './row';
import { siteConnectionUserSql } from '../site-outage-sql';
import type { OnboardingPauseReason, SaveOnboardingProgressInput, SiteHistoryOnboardingRow } from '@/features/solar/contracts/history-onboarding';

const resumePaused = `status = 'active',
           pause_reason = NULL,
           failures = 0,
           next_attempt_at = NULL,
           wait_reason = NULL,
           updated_at = now()`;

export async function saveProgress(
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

export async function pauseForAuth(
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

export async function resumePausedForUser(userId: string): Promise<number> {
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

export async function resumePausedForSite(siteId: string): Promise<number> {
  const res = await pool.query(
    `UPDATE "SiteHistoryOnboarding"
     SET ${resumePaused}
     WHERE site_id = $1 AND status = 'paused'`,
    [siteId],
  );
  return res.rowCount ?? 0;
}
