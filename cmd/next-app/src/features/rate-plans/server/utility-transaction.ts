import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { SiteRepo } from '@/lib/site-repo';
import { enqueueReattributionOnClient, logReattributionEnqueued } from './tariff-reattribution-queue';
import { bumpSiteTimelineRevisionOnClient } from './tariff-selection-store';
import { affectedHistory } from '../domain/affected-history';
export { affectedHistory } from '../domain/affected-history';

import { withTransaction } from '@/lib/pg-transaction';

type Range = { from: string; to: string | null };

export async function writeUtilityChange(
  siteId: string,
  userId: string,
  trigger: 'estimate' | 'create',
  write: (client: PoolClient) => Promise<{ changed: boolean; ranges: readonly Range[] }>,
) {
  let logQueued: (() => void) | undefined;
  const { range, changed } = await withTransaction(pool, async client => {
    const result = await write(client);
    const range = affectedHistory(result.ranges);
    const changed = result.changed || range !== null;
    if (range) {
      const params = { siteId, requestedByUserId: userId, trigger, ...range };
      const queued = await enqueueReattributionOnClient(client, params);
      logQueued = () => logReattributionEnqueued(params, queued);
    }
    if (changed) await bumpSiteTimelineRevisionOnClient(client, siteId);
    return { range, changed };
  });
  if (changed) new SiteRepo().invalidateCache(siteId);
  logQueued?.();
  return range;
}
