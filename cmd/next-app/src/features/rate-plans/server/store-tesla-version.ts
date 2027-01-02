import { affectedHistory } from '../domain/affected-history';
import { pool } from '@/lib/db';
import { ParsedTariff, tariffContentHash } from '@/lib/importer/tariff-parser';
import { deriveRatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { SiteRepo } from '@/lib/site-repo';
import { enqueueReattributionOnClient, logReattributionEnqueued, type EnqueueReattributionParams } from './tariff-reattribution-queue';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { bumpSiteTimelineRevisionOnClient } from './tariff-selection-store';
import { insertTariffGraph } from './tariff-graph';
import { withTransaction } from '@/lib/pg-transaction';
import { placeTeslaPlan } from './tesla-plan-placement';

/**
 * Append a new Tesla tariff version (Tariff + seasons + schedules) without
 * deleting prior versions or overwriting active manual effective-date spans.
 * Deduplicates against the latest source = 'tesla' version. Returns whether a version was stored.
 * `requireNoTariff` stores nothing when the site already has a Tesla or manual tariff (checked
 * under the lock); URDB estimates don't count.
 */
export async function addTariffVersion(
  siteId: string,
  parsed: ParsedTariff,
  metadata?: { name: string | null; code: string | null },
  options: { requireNoTariff?: boolean } = {}
): Promise<boolean> {
  const newHash = tariffContentHash(parsed);
  const result = await withTransaction(pool, async client => {
    // Acquire write lock on the parent Site row to serialize concurrent tariff updates for this site.
    const siteLock = await client.query<{ rate_country?: string | null; timezone?: string | null }>(
      'SELECT rate_country, timezone FROM "Site" WHERE id = $1 FOR UPDATE',
      [siteId]
    );
    const isUsEligible = deriveRatePlanEligibility(siteLock.rows[0]?.rate_country ?? null) === 'us';
    const nextUtilityStatus = isUsEligible ? 'pending' : 'ready';

    // A backfill of the plan saved in Site.json is stale once a Tesla or manual tariff exists: a sync may
    // have stored a newer plan since the caller chose this site. Checked under the site lock.
    if (options.requireNoTariff) {
      const existing = await client.query(`SELECT 1 FROM "Tariff" WHERE site_id = $1 AND source <> 'estimated' LIMIT 1`, [siteId]);
      if (existing.rowCount) return { changed: false, invalidate: false };
    }

    // Deduplicate against the latest 'tesla' tariff so an active manual plan
    // does not cause repeated Tesla syncs to insert duplicate versions.
    const latestTesla = (await client.query<{ id: number; content_hash: string | null }>(
      `SELECT id, content_hash FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' ORDER BY id DESC LIMIT 1`,
      [siteId]
    )).rows[0];
    if (latestTesla?.content_hash === newHash) {
      let metadataUpdated = false;
      if (metadata) {
        const updated = await client.query(`UPDATE "Tariff" SET plan_name = $2, plan_code = $3 WHERE id = $1 AND (plan_name IS DISTINCT FROM $2 OR plan_code IS DISTINCT FROM $3)`, [latestTesla.id, metadata.name, metadata.code]);
        if (updated.rowCount) {
          metadataUpdated = true;
          if (isUsEligible) {
            await client.query(`INSERT INTO "SiteUtility" (site_id, choice, status) VALUES ($1, 'auto', 'pending') ON CONFLICT (site_id) DO UPDATE SET status = 'pending', updated_at = clock_timestamp()`, [siteId]);
          }
          await bumpSiteTimelineRevisionOnClient(client, siteId);
        }
      }
      return { changed: false, invalidate: metadataUpdated };
    }

    const newTariffId = await insertTariffGraph(client, siteId, parsed, 'tesla', null, false, newHash);
    if (metadata) await client.query('UPDATE "Tariff" SET plan_name = $2, plan_code = $3 WHERE id = $1', [newTariffId, metadata.name, metadata.code]);
    await client.query(
      `INSERT INTO "SiteUtility" (site_id, choice, status, next_check_at)
       VALUES ($1, 'auto', $2, NULL)
       ON CONFLICT (site_id) DO UPDATE
       SET status = $2,
           next_check_at = CASE WHEN $2 = 'pending' THEN "SiteUtility".next_check_at ELSE NULL END,
           updated_at = now()`,
      [siteId, nextUtilityStatus]
    );
    const { today, range } = await placeTeslaPlan(client, siteId, newTariffId, newHash, siteLock.rows[0]?.timezone ?? 'UTC');
    const changes = (await applyEstimatesOnClient(client, siteId, today)).changed;
    const history = affectedHistory(changes, range);
    const request: EnqueueReattributionParams | null = history
      ? { ...history, siteId, requestedByUserId: null, trigger: 'tesla_sync' }
      : null;
    const queued = request && await enqueueReattributionOnClient(client, request);
    await bumpSiteTimelineRevisionOnClient(client, siteId);
    return { changed: true, invalidate: true, request, queued };
  });

  if (result.invalidate) new SiteRepo().invalidateCache(siteId);
  if (result.request && result.queued) logReattributionEnqueued(result.request, result.queued);
  return result.changed;
}
