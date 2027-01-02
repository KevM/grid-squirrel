import { clearUnprotectedUrdbSourcesOnClient } from './estimate-protection';
import type { PoolClient } from 'pg';
import { assertUsRatePlanEligibility, deriveRatePlanEligibility, UtilityChangedError } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { TariffNotFoundError } from './tariff-not-found';

import { writeUtilityChange } from './utility-transaction';

/** The owner's public plan pick for the current period; false when the utility changed or was skipped. */
export async function setPlanLabelOnClient(client: PoolClient, siteId: string, userId: string, label: string, expectedUtility: string): Promise<boolean> {
  const updated = await client.query(`UPDATE "SiteUtility" SET urdb_plan_label = $2, status = 'pending', attempt_count = 0, next_check_at = NULL, updated_by_user_id = $3, updated_at = now() WHERE site_id = $1 AND urdb_utility = $4 AND choice <> 'skipped'`, [siteId, label, userId, expectedUtility]);
  return (updated.rowCount ?? 0) > 0;
}

export async function writeSiteUtility(siteId: string, userId: string, input: { name: string } | { skipped: true }) {
  await writeUtilityChange(siteId, userId, 'estimate', async client => {
    const site = await client.query<{ id: string; timezone?: string | null; rate_country?: string | null }>(
      'SELECT id, timezone, rate_country FROM "Site" WHERE id = $1 FOR UPDATE',
      [siteId]
    );
    const siteRow = site.rows[0];
    if (!siteRow) throw new TariffNotFoundError('Site not found');
    const skipped = 'skipped' in input;
    if (!skipped) {
      assertUsRatePlanEligibility(deriveRatePlanEligibility(siteRow.rate_country ?? null));
    }
    await client.query(`INSERT INTO "SiteUtility" (site_id, urdb_utility, choice, status, updated_by_user_id)
      VALUES ($1, $2, $3, 'pending', $4) ON CONFLICT (site_id) DO UPDATE SET urdb_utility = EXCLUDED.urdb_utility, choice = EXCLUDED.choice, urdb_plan_label = NULL, urdb_reference_label = NULL, urdb_reference_from = NULL, status = 'pending', attempt_count = 0, next_check_at = NULL, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
    [siteId, skipped ? null : input.name, skipped ? 'skipped' : 'owner', userId]);
    if (skipped) {
      // Removing estimates needs no OpenEI call, so do it now rather than on the next cron run.
      const timezone = siteRow.timezone || 'UTC';
      // Protect owner-selected public source records and owner_history while removing automatic estimate sources.
      await clearUnprotectedUrdbSourcesOnClient(client, siteId);
      const { changed } = await applyEstimatesOnClient(client, siteId, siteLocalDateString(new Date(), timezone));
      await client.query(`UPDATE "SiteUtility" SET status = 'ready', checked_at = now(), next_check_at = now() + interval '7 days', updated_at = clock_timestamp() WHERE site_id = $1`, [siteId]);
      return { changed: true, ranges: changed };
    }
    return { changed: true, ranges: [] };
  });
}

export async function writePlanLabel(siteId: string, userId: string, label: string, expectedUtility: string) {
  await writeUtilityChange(siteId, userId, 'estimate', async client => {
    const site = await client.query<{ id: string; rate_country?: string | null }>(
      'SELECT id, rate_country FROM "Site" WHERE id = $1 FOR UPDATE',
      [siteId]
    );
    if (!site.rows[0]) throw new TariffNotFoundError('Site not found');
    assertUsRatePlanEligibility(deriveRatePlanEligibility(site.rows[0].rate_country ?? null));
    if (!(await setPlanLabelOnClient(client, siteId, userId, label, expectedUtility))) throw new UtilityChangedError('Utility changed. Choose a rate plan again.');
    return { changed: true, ranges: [] };
  });
}
