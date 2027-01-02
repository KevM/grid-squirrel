import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { withTransaction } from '@/lib/pg-transaction';
import { SiteRepo } from '@/lib/site-repo';
import { TariffNotFoundError } from './tariff-not-found';
import type { ApplyTariffSelectionResult } from './apply-selection';
import { enqueueReattributionOnClient, logReattributionEnqueued, type EnqueueReattributionParams } from './tariff-reattribution-queue';

interface LockedSite {
  id: string;
  timezone: string;
  currency: string;
  rate_country?: string | null;
}

type Change = Pick<ApplyTariffSelectionResult, 'unchanged' | 'reattributionRange'>;

// Reference changes never affect billed history. Mixed imports return only the
// combined range of their actual changes.
export async function commitSelection<T extends Change>(
  siteId: string,
  userId: string,
  scope: 'actual' | 'reference' | 'mixed',
  apply: (client: PoolClient, site: LockedSite) => Promise<T>,
): Promise<T> {
  let logQueued: (() => void) | undefined;
  const result = await withTransaction(pool, async client => {
    const siteRes = await client.query<LockedSite>(
      `SELECT id, timezone,
              COALESCE(json -> 'tariff_content_v2' ->> 'currency', json ->> 'currency', 'USD') AS currency,
              rate_country
       FROM "Site" WHERE id = $1 FOR UPDATE`,
      [siteId]
    );
    const site = siteRes.rows[0];
    if (!site) throw new TariffNotFoundError('Site not found');
    const result = await apply(client, site);
    if (scope !== 'reference' && result.reattributionRange) {
      const params: EnqueueReattributionParams = {
        siteId, ...result.reattributionRange, requestedByUserId: userId, trigger: 'update',
      };
      const queued = await enqueueReattributionOnClient(client, params);
      logQueued = () => logReattributionEnqueued(params, queued);
    }
    return result;
  });
  if (!result.unchanged) new SiteRepo().invalidateCache(siteId);
  logQueued?.();
  return result;
}
