import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { SiteRepo } from '@/lib/site-repo';
import { enqueueReattributionOnClient, logReattributionEnqueued } from './tariff-reattribution-queue';
import { bumpSiteTimelineRevisionOnClient } from './tariff-selection-store';
import { maxEnd, minDate } from '../domain/period-dates';

import { tryRollback } from '@/lib/pg-transaction';

type Range = { from: string; to: string | null };

export function affectedHistory(ranges: readonly Range[]) {
  if (!ranges.length) return null;
  let { from: fromDate, to: toDate } = ranges[0];
  for (const range of ranges) {
    fromDate = minDate(fromDate, range.from);
    toDate = maxEnd(toDate, range.to);
  }
  return { fromDate, toDate };
}

export async function writeUtilityChange(
  siteId: string,
  userId: string,
  trigger: 'estimate' | 'create',
  write: (client: PoolClient) => Promise<{ changed: boolean; ranges: readonly Range[] }>,
) {
  const client = await pool.connect();
  let discard = false;
  let changed = false;
  let range: ReturnType<typeof affectedHistory> = null;
  let logQueued: (() => void) | undefined;
  try {
    await client.query('BEGIN');
    const result = await write(client);
    range = affectedHistory(result.ranges);
    changed = result.changed || range !== null;
    if (range) {
      const params = { siteId, requestedByUserId: userId, trigger, ...range };
      const queued = await enqueueReattributionOnClient(client, params);
      logQueued = () => logReattributionEnqueued(params, queued);
    }
    if (changed) await bumpSiteTimelineRevisionOnClient(client, siteId);
    await client.query('COMMIT');
  } catch (error) {
    discard = !await tryRollback(client);
    throw error;
  } finally {
    client.release(discard);
  }
  if (changed) new SiteRepo().invalidateCache(siteId);
  logQueued?.();
  return range;
}
