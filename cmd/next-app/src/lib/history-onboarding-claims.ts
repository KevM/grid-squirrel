import { pool } from './db';
import { historyRetryDueSql } from './history-maintenance';
import { siteConnectionUserSql } from './site-outage-sql';
import { usableTeslaConnectionSql } from './tesla-refresh-outcome';
import type { SiteHistoryOnboardingRow } from '@/features/solar/contracts/history-onboarding';
import { mapRow, type RawOnboardingRow } from './history-onboarding-row';

// The interactive caller checks backoff before requesting a specific site.
// Cron also checks deadlines and connection health inside its selection query.
const claimable = "(o.status = 'active' OR (o.status = 'running' AND o.lock_expires_at < now()))";

function leaseUpdate(lock: number, seconds: number) {
  return `status = 'running',
          lock_id = $${lock},
          lock_expires_at = now() + make_interval(secs => $${seconds}),
          updated_at = now()`;
}

export async function claimLease(siteId: string, lockId: string, leaseSeconds: number): Promise<SiteHistoryOnboardingRow | null> {
  const res = await pool.query<RawOnboardingRow>(
    `UPDATE "SiteHistoryOnboarding" o
     SET ${leaseUpdate(2, 3)}
     WHERE site_id = $1
       AND ${claimable}
     RETURNING *`,
    [siteId, lockId, leaseSeconds],
  );
  return res.rows[0] ? mapRow(res.rows[0]) : null;
}

export async function claimNextDue(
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
         AND ${historyRetryDueSql('now()')}
       ORDER BY o.next_attempt_at NULLS FIRST, o.updated_at ASC
       LIMIT $3
       FOR UPDATE OF o SKIP LOCKED
     ),
     claimed AS (
       UPDATE "SiteHistoryOnboarding" o
       SET ${leaseUpdate(1, 2)}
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
