import { withTransaction } from '@/lib/pg-transaction';
import { pool } from '@/lib/db';
import { SYSTEM_COST_COMPONENTS, type SystemCostsInput } from '@/lib/system-costs';
import { SiteRepo } from '@/lib/site-repo';
import { TariffNotFoundError } from './tariff-not-found';
import { loadTimeline } from './load-timeline';
import type { SiteTariffsTimelineResponse } from '../contracts/tariff-contract';

/** Replaces both components: a `null` component deletes its row. Costs are not re-attributed. */
export async function saveSystemCosts(siteId: string, userId: string, input: SystemCostsInput): Promise<SiteTariffsTimelineResponse> {
  await withTransaction(pool, async client => {
    const site = await client.query('SELECT id FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
    if (!site.rowCount) throw new TariffNotFoundError('Site not found');
    for (const component of SYSTEM_COST_COMPONENTS) {
      const cost = input[component];
      if (!cost) {
        await client.query('DELETE FROM "SiteSystemCost" WHERE site_id = $1 AND component = $2', [siteId, component]);
        continue;
      }
      await client.query(
        `INSERT INTO "SiteSystemCost" (site_id, component, install_date, price, tax_credit_percent, incentives, updated_by_user_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (site_id, component) DO UPDATE SET install_date = EXCLUDED.install_date, price = EXCLUDED.price,
           tax_credit_percent = EXCLUDED.tax_credit_percent, incentives = EXCLUDED.incentives,
           updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
        [siteId, component, cost.installDate, cost.price, cost.taxCreditPercent, cost.incentives, userId]
      );
    }
  });
  new SiteRepo().invalidateCache(siteId);
  return loadTimeline(siteId, userId);
}
