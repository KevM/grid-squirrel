import { pool } from '../db';
import { mapRow, type RawOnboardingRow } from './row';
import type { SiteHistoryOnboardingRow } from '@/features/solar/contracts/history-onboarding';

// Restart clears detection unconditionally. Location edits do so only when
// the layout was invalidated ($2). The checked range and day count are separate.
const detectionDefaults = {
  last_assessed_checked_days: "0",
  detected_targets: "NULL",
  sorted_checked_days: "NULL",
  producing_days: "NULL",
  clear_days: "NULL",
  last_outlook: "NULL",
  day_ledger_first_day: "NULL",
  day_ledger_types: "''",
  checkpoint_ran_at: "NULL",
  checkpoint_azimuth_range_90: "NULL",
} satisfies Partial<Record<keyof RawOnboardingRow, string>>;

function resetDetectionSql(whenLayoutCleared: boolean) {
  return Object.entries(detectionDefaults).map(([column, value]) => whenLayoutCleared
    ? `${column} = CASE WHEN $2 THEN ${value} ELSE ${column} END`
    : `${column} = ${value}`
  ).join(',\n           ');
}

export async function getBySiteId(siteId: string): Promise<SiteHistoryOnboardingRow | null> {
  const res = await pool.query<RawOnboardingRow>(
    'SELECT * FROM "SiteHistoryOnboarding" WHERE site_id = $1',
    [siteId],
  );
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}

export async function ensureActive(siteId: string, checkedUntil: string): Promise<SiteHistoryOnboardingRow> {
  await pool.query(
    `INSERT INTO "SiteHistoryOnboarding" (site_id, status, checked_until, oldest_checked)
     VALUES ($1, 'active', $2::date, $2::date)
     ON CONFLICT (site_id) DO NOTHING`,
    [siteId, checkedUntil],
  );
  const row = await getBySiteId(siteId);
  if (!row) throw new Error(`Failed to ensure SiteHistoryOnboarding row for ${siteId}`);
  return row;
}

export async function restart(siteId: string, checkedUntil: string): Promise<SiteHistoryOnboardingRow> {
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
       ${resetDetectionSql(false)},
       days_with_data = 0,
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
export async function reactivateForLocationChange(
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
         ${resetDetectionSql(true)},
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
