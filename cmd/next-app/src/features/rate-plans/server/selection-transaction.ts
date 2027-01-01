import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { tryRollback } from '@/lib/pg-transaction';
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
  const client = await pool.connect();
  let discard = false;
  let result: T;
  let logQueued: (() => void) | undefined;
  try {
    await client.query('BEGIN');
    const siteRes = await client.query<LockedSite>(
      `SELECT id, timezone,
              COALESCE(json -> 'tariff_content_v2' ->> 'currency', json ->> 'currency', 'USD') AS currency,
              rate_country
       FROM "Site" WHERE id = $1 FOR UPDATE`,
      [siteId]
    );
    const site = siteRes.rows[0];
    if (!site) throw new TariffNotFoundError('Site not found');
    result = await apply(client, site);
    if (scope !== 'reference' && result.reattributionRange) {
      const params: EnqueueReattributionParams = {
        siteId, ...result.reattributionRange, requestedByUserId: userId, trigger: 'update',
      };
      const queued = await enqueueReattributionOnClient(client, params);
      logQueued = () => logReattributionEnqueued(params, queued);
    }
    await client.query('COMMIT');
  } catch (error) {
    discard = !await tryRollback(client);
    throw error;
  } finally {
    client.release(discard);
  }
  if (!result.unchanged) new SiteRepo().invalidateCache(siteId);
  logQueued?.();
  return result;
}
