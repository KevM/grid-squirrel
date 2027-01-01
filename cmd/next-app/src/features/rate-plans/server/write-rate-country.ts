import type { PoolClient } from 'pg';
import type { RateCountrySource, RatePlanEligibility } from '@/lib/db-types';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { deriveRatePlanEligibility, shouldApplyRateCountryWrite, validateSiteRateCountryInput } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { clearUnprotectedUrdbSourcesOnClient, applyEstimatesOnClient } from './tariff-estimate-store';
import { TariffNotFoundError } from './tariff-not-found';

import { writeUtilityChange } from './utility-transaction';

async function hasUnprotectedPublicStateOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string
): Promise<boolean> {
  const res = await client.query<{ found: number }>(
    `SELECT 1 AS found
     FROM "TariffEffectivePeriod" p
     LEFT JOIN "TariffSelection" sel ON sel.id = p.selection_id
     WHERE p.site_id = $1 AND p.source = 'estimated'
       AND p.updated_by_user_id IS NULL
       AND COALESCE(sel.choice_kind, 'automatic') <> 'owner'
     UNION ALL
     SELECT 1 AS found
     FROM "TariffReferencePeriod" rp
     LEFT JOIN "TariffSelection" sel ON sel.id = rp.selection_id
     WHERE rp.site_id = $1 AND rp.source = 'estimated'
       AND rp.updated_by_user_id IS NULL
       AND COALESCE(sel.choice_kind, 'automatic') <> 'owner'
     UNION ALL
     SELECT 1 AS found
     FROM "TariffUrdbSource" u
     WHERE u.site_id = $1
       AND (
         u.role = 'tesla_anchor'
         OR (
           u.role IN ('estimated_actual', 'estimated_reference')
           AND NOT EXISTS (
             SELECT 1 FROM "TariffSelection" s
             WHERE s.tariff_id = u.tariff_id AND s.site_id = u.site_id AND s.choice_kind = 'owner'
           )
           AND NOT EXISTS (
             SELECT 1 FROM "TariffEffectivePeriod" p
             WHERE p.tariff_id = u.tariff_id AND p.site_id = u.site_id AND p.updated_by_user_id IS NOT NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM "TariffReferencePeriod" rp
             WHERE rp.tariff_id = u.tariff_id AND rp.site_id = u.site_id AND rp.updated_by_user_id IS NOT NULL
           )
         )
       )
     LIMIT 1`,
    [siteId]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function writeRateCountry(siteId: string, userId: string, rawInput: unknown) {
  const input = validateSiteRateCountryInput(rawInput);
  let applied = false;
  let anyChange = false;
  let finalCountryCode: string | null = null;
  let finalEligibility: RatePlanEligibility = 'unknown';
  const range = await writeUtilityChange(siteId, userId, 'estimate', async client => {
    let ranges: Array<{ from: string; to: string | null }> = [];
    const siteRes = await client.query<{
      id: string;
      timezone: string;
      rate_country: string | null;
      rate_country_source: RateCountrySource | null;
    }>(
      `SELECT id, timezone, rate_country, rate_country_source
       FROM "Site" WHERE id = $1 FOR UPDATE`,
      [siteId]
    );
    const site = siteRes.rows[0];
    if (!site) throw new TariffNotFoundError('Site not found');

    const currentEligibility = deriveRatePlanEligibility(site.rate_country ?? null);
    const decision = shouldApplyRateCountryWrite(
      {
        countryCode: site.rate_country ?? null,
        source: site.rate_country_source ?? null,
      },
      input
    );
    applied = decision.apply;
    finalCountryCode = decision.nextCountryCode;
    finalEligibility = deriveRatePlanEligibility(decision.nextCountryCode);
    const timezone = site.timezone || 'UTC';
    const today = siteLocalDateString(new Date(), timezone);

    if (decision.apply) {
      await client.query(
        `UPDATE "Site"
         SET rate_country = $2,
             rate_country_source = $3,
             rate_country_updated_at = now()
         WHERE id = $1`,
        [siteId, decision.nextCountryCode, decision.nextSource]
      );
      anyChange = true;
    }

    if (finalEligibility === 'us') {
      if (currentEligibility !== 'us') {
        await client.query(
          `INSERT INTO "SiteUtility" (site_id, choice, status, next_check_at, updated_at)
           VALUES ($1, 'auto', 'pending', NULL, clock_timestamp())
           ON CONFLICT (site_id) DO UPDATE
           SET status = CASE WHEN "SiteUtility".choice = 'skipped' THEN 'ready' ELSE 'pending' END,
               next_check_at = NULL,
               attempt_count = 0,
               last_error = NULL,
               updated_at = clock_timestamp()`,
          [siteId]
        );
        anyChange = true;
      }
    } else if (
      decision.apply ||
      currentEligibility === 'us' ||
      (await hasUnprotectedPublicStateOnClient(client, siteId))
    ) {
      await clearUnprotectedUrdbSourcesOnClient(client, siteId);
      const { changed } = await applyEstimatesOnClient(client, siteId, today);
      ranges = changed;
      await client.query(
        `UPDATE "SiteUtility"
         SET urdb_utility = CASE WHEN choice = 'auto' AND $2 = 'outside_us' THEN NULL ELSE urdb_utility END,
             status = 'ready',
             attempt_count = 0,
             last_error = NULL,
             next_check_at = NULL,
             updated_at = clock_timestamp()
         WHERE site_id = $1`,
        [siteId, finalEligibility]
      );
    }
    return { changed: anyChange, ranges };
  });
  logEvent('info', 'site.rate_country.updated', {
    countryCode: finalCountryCode,
    source: input.source,
    eligibility: finalEligibility,
    applied,
    reattributed: range !== null,
    accountId: accountFingerprint(userId),
  });
  return range;
}
