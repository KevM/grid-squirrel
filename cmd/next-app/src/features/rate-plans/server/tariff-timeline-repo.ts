import { billingOwnerSql } from '@/lib/utility-service-billing';
import { commitSelection } from './selection-transaction';
import { applyHandoff, type HandoffInput } from './apply-handoff';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import type { RateCountrySource, RatePlanEligibility, Tariff, TariffSchedule, TariffSelectionScope, TariffSource } from '@/lib/db-types';
import { buildDefaultTariff, tariffContentHash } from '@/lib/importer/tariff-parser';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { SYSTEM_COST_COMPONENTS, type SystemCostsInput } from '@/lib/system-costs';
import { SiteRepo } from '@/lib/site-repo';
import { fillWindowBounds, loadHistoryWindow, loadHistoryWindowInput, uncoveredPieces, type HistoryWindow } from '@/features/rate-plans/server/urdb/history-window';
import type { ExpandedRevision } from '@/features/rate-plans/server/urdb/history-expand';
import { enqueueReattributionOnClient, logReattributionEnqueued, type EnqueuedReattribution, type EnqueueReattributionParams } from './tariff-reattribution-queue';
import { type FollowedReferencePlan, type ExistingTimelineSpanInput } from './tariff-selection';
import type { SiteRateCountryDTO, SiteTariffsTimelineResponse, TariffSeasonInput, TariffSelectionRequest } from '@/features/rate-plans/contracts/tariff-contract';
import {
  assertUsRatePlanEligibility,
  deriveRatePlanEligibility,
  PublicPlansIneligibleError,
  shouldApplyRateCountryWrite,
  UtilityChangedError,
  validateSiteRateCountryInput,
} from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { compileSeasonsToParsedTariff, computeSpanMutations, decompileTariffToSeasons, MAX_EFFECTIVE_PERIODS_PER_SITE, tariffHasDaySpecificSchedules, TariffValidationError, validateTariffPlanInput, type TariffPlanWriteInput } from '@/features/rate-plans/domain/tariff-timeline';
import { pickTariffIdForDate, type EffectivePeriodPick } from '../domain/effective-period';
import { toIsoOrNull } from './timeline-response';
import { insertTariffGraph, hydrateTariffs } from './tariff-graph';
import { loadExistingSpans, applySpanMutationPlan } from './tariff-period-store';
import { clearUnprotectedUrdbSourcesOnClient, applyEstimatesOnClient } from './tariff-estimate-store';
import { availableEstimateName } from './tariff-names';
import { bumpSiteTimelineRevisionOnClient, insertTariffSelectionOnClient } from './tariff-selection-store';
import { TariffNotFoundError } from './tariff-not-found';
import { maxEnd, minDate } from '../domain/period-dates';
import { loadScopePeriodRows, loadScopeSelectionSpans } from './selection-spans';
import { collectReplacedOriginalsOnClient, storeSelectionOriginalsOnClient } from './tariff-restoration';
import { applyTariffSelectionOnClient, type ApplyTariffSelectionResult, type ApplyTariffSelectionInput } from './apply-selection';
import { writeFixedComparisonsOnClient, type FixedComparisonWrite } from './fixed-comparisons';

import { createManualPeriod, updatePeriod, deleteManualPeriod } from './actual-period-edits';
import { createReferencePeriod, updateReferencePeriod, deleteReferencePeriod } from './reference-period-edits';

import { loadTimeline } from './load-timeline';
import { loadSelectionAuditHistory, type SelectionAuditRecord } from './selection-audit';

import { commitReviewedSelection } from './commit-reviewed-selection';
import type { CommitReviewedSelectionInput, SitePublicConversionContext } from './selection-candidates';
import { loadSiteSellFallbackOnClient, loadSelectionTimelineSnapshot, type SelectionTimelineSnapshot } from './selection-snapshot';

export { TariffSelectionConflictError } from './commit-reviewed-selection';
export { resolvePublicSelectionPlans, type CommitReviewedSelectionInput, type PreparedPublicSelection, type ResolvedPublicCandidatePlan, type SitePublicConversionContext } from './selection-candidates';
export { loadSiteSellFallbackOnClient, type SelectionTimelineSnapshot } from './selection-snapshot';
export type { SelectionAuditRecord } from './selection-audit';
export { PublicPlansIneligibleError, UtilityChangedError };

export { TariffNotFoundError };

/** The owner's public plan pick for the current period; false when the utility changed or was skipped. */
async function setPlanLabelOnClient(client: PoolClient, siteId: string, userId: string, label: string, expectedUtility: string): Promise<boolean> {
  const updated = await client.query(`UPDATE "SiteUtility" SET urdb_plan_label = $2, status = 'pending', attempt_count = 0, next_check_at = NULL, updated_by_user_id = $3, updated_at = now() WHERE site_id = $1 AND urdb_utility = $4 AND choice <> 'skipped'`, [siteId, label, userId, expectedUtility]);
  if ((updated.rowCount ?? 0) > 0) {
    await bumpSiteTimelineRevisionOnClient(client, siteId);
    return true;
  }
  return false;
}

export interface SiteUtilityContextResult {
  name: string | null;
  timezone: string;
  currency?: string;
  choice?: 'auto' | 'owner' | 'skipped' | null;
  followedReference?: FollowedReferencePlan;
  rateCountry?: string | null;
  rateCountrySource?: RateCountrySource | null;
  rateCountryUpdatedAt?: string | null;
  eligibility?: RatePlanEligibility;
}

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

/** The actual plan that covers a date, with the fields the Sync to Tesla service needs. */
export interface ActiveActualPlan {
  tariffId: number;
  selectionId: number | null;
  source: TariffSource;
  name: string;
  seasons: TariffSeasonInput[];
  /** True when the plan has rules for specific weekdays that `seasons` (Monday and Saturday) cannot show. */
  daySpecific: boolean;
}

/**
 * The actual plan covering `today`, or null when none covers it (no fallback to a neighbouring plan).
 * Read through `client` when the caller holds the Site lock.
 */
export async function loadActiveActualPlanOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  today: string
): Promise<ActiveActualPlan | null> {
  const rows = await loadScopePeriodRows(client, siteId, 'actual');
  const row = rows.find(r =>
    r.effective_from.slice(0, 10) <= today && (r.effective_to === null || r.effective_to.slice(0, 10) >= today)
  );
  if (!row) return null;
  const tariffId = Number(row.tariff_id);
  const tariff = (await hydrateTariffs(client, [tariffId])).get(tariffId);
  if (!tariff) return null;
  return {
    tariffId,
    selectionId: row.selection_id === null || row.selection_id === undefined ? null : Number(row.selection_id),
    source: row.source,
    name: row.name || 'Rate Plan',
    seasons: decompileTariffToSeasons(tariff),
    daySpecific: tariffHasDaySpecificSchedules(tariff),
  };
}

export class TariffTimelineRepo {
  /** See loadActiveActualPlanOnClient. Reads from the pool unless a client is given. */
  async loadActiveActualPlan(
    siteId: string,
    today: string,
    client?: Pick<PoolClient, 'query'>
  ): Promise<ActiveActualPlan | null> {
    return loadActiveActualPlanOnClient(client ?? pool, siteId, today);
  }

  async getSiteUtilityContext(siteId: string): Promise<SiteUtilityContextResult | null> {
    const result = await pool.query<{
      name: string | null;
      timezone: string;
      currency: string;
      choice: 'auto' | 'owner' | 'skipped' | null;
      urdb_reference_label: string | null;
      urdb_reference_from: string | null;
      rate_country: string | null;
      rate_country_source: RateCountrySource | null;
      rate_country_updated_at: Date | string | null;
    }>(
      `SELECT u.urdb_utility AS name,
              s.timezone,
              COALESCE(s.json -> 'tariff_content_v2' ->> 'currency', s.json ->> 'currency', 'USD') AS currency,
              u.choice,
              u.urdb_reference_label,
              u.urdb_reference_from::text AS urdb_reference_from,
              s.rate_country,
              s.rate_country_source,
              s.rate_country_updated_at
       FROM "Site" s
       LEFT JOIN "SiteUtility" u ON u.site_id = s.id
       WHERE s.id = $1`,
      [siteId]
    );
    const row = result.rows[0];
    if (!row) return null;
    const rateCountry = row.rate_country ?? null;
    return {
      name: row.name,
      timezone: row.timezone,
      currency: row.currency,
      choice: row.choice,
      followedReference: { label: row.urdb_reference_label ?? null, from: row.urdb_reference_from ?? null },
      rateCountry,
      rateCountrySource: row.rate_country_source ?? null,
      rateCountryUpdatedAt: toIsoOrNull(row.rate_country_updated_at),
      eligibility: deriveRatePlanEligibility(rateCountry),
    };
  }

  async getSiteRateCountry(siteId: string): Promise<SiteRateCountryDTO> {
    const res = await pool.query<{
      rate_country: string | null;
      rate_country_source: RateCountrySource | null;
      rate_country_updated_at: Date | string | null;
    }>(
      `SELECT rate_country, rate_country_source, rate_country_updated_at
       FROM "Site" WHERE id = $1`,
      [siteId]
    );
    const row = res.rows[0];
    if (!row) throw new TariffNotFoundError('Site not found');
    const countryCode = row.rate_country ?? null;
    return {
      countryCode,
      source: countryCode ? (row.rate_country_source ?? null) : null,
      updatedAt: toIsoOrNull(row.rate_country_updated_at),
      eligibility: deriveRatePlanEligibility(countryCode),
    };
  }

  async setSiteRateCountry(
    siteId: string,
    userId: string,
    rawInput: unknown
  ): Promise<{
    timeline: SiteTariffsTimelineResponse;
    reattributionRange: { fromDate: string; toDate: string | null } | null;
  }> {
    const input = validateSiteRateCountryInput(rawInput);
    const client = await pool.connect();
    let reattribution: EnqueueReattributionParams | null = null;
    let queued: EnqueuedReattribution | null = null;
    let applied = false;
    let anyChange = false;
    let finalCountryCode: string | null = null;
    let finalEligibility: RatePlanEligibility = 'unknown';

    try {
      await client.query('BEGIN');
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
        if (changed.length > 0) {
          reattribution = {
            siteId,
            fromDate: changed.reduce((min, range) => minDate(min, range.from), changed[0].from),
            toDate: changed.reduce<string | null>((max, range) => maxEnd(max, range.to), changed[0].to),
            requestedByUserId: userId,
            trigger: 'estimate',
          };
          queued = await enqueueReattributionOnClient(client, reattribution);
          anyChange = true;
        }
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

      if (anyChange) {
        await bumpSiteTimelineRevisionOnClient(client, siteId);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    if (anyChange) {
      new SiteRepo().invalidateCache(siteId);
    }
    if (reattribution && queued) {
      logReattributionEnqueued(reattribution, queued);
    }
    logEvent('info', 'site.rate_country.updated', {
      countryCode: finalCountryCode,
      source: input.source,
      eligibility: finalEligibility,
      applied,
      reattributed: reattribution !== null,
      accountId: accountFingerprint(userId),
    });

    return {
      timeline: await this.getTimeline(siteId, userId),
      reattributionRange: reattribution ? { fromDate: reattribution.fromDate, toDate: reattribution.toDate } : null,
    };
  }

  async loadSitePublicConversionContext(
    siteId: string,
    effectiveDate?: string
  ): Promise<SitePublicConversionContext> {
    return loadSiteSellFallbackOnClient(pool, siteId, effectiveDate);
  }

  async loadSelectionTimelineSnapshot(params: {
    siteId: string;
    scope: TariffSelectionScope;
    viewerUserId: string | null;
    request: TariffSelectionRequest;
    comparisonRevisionStarts?: string[];
  }): Promise<SelectionTimelineSnapshot> {
    return loadSelectionTimelineSnapshot(params);
  }

  /** The fill window (null when nothing is left to fill) and the newest real Tesla version, for the history guide. */
  async getRatePlanHistoryInputs(siteId: string, today: string): Promise<{ window: HistoryWindow | null; tesla: Tariff | null }> {
    const window = await loadHistoryWindow(pool, siteId, today);
    const fallbackHash = tariffContentHash(buildDefaultTariff('Default Rate'));
    const latest = (await pool.query<{ id: number }>(`SELECT id FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' AND content_hash IS DISTINCT FROM $2 ORDER BY updated DESC, id DESC LIMIT 1`, [siteId, fallbackHash])).rows[0];
    const tesla = latest ? (await hydrateTariffs(pool, [Number(latest.id)])).get(Number(latest.id)) ?? null : null;
    return { window, tesla };
  }

  async getSiteUtility(siteId: string): Promise<string | null> {
    const result = await pool.query<{ urdb_utility: string | null }>('SELECT urdb_utility FROM "SiteUtility" WHERE site_id = $1', [siteId]);
    return result.rows[0]?.urdb_utility ?? null;
  }

  async setSiteUtility(siteId: string, userId: string, input: { name: string } | { skipped: true }): Promise<SiteTariffsTimelineResponse> {
    const client = await pool.connect();
    let reattribution: EnqueueReattributionParams | null = null;
    let queued: EnqueuedReattribution | null = null;
    try {
      await client.query('BEGIN');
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
        if (changed.length) {
          reattribution = {
            siteId,
            fromDate: changed.reduce((min, range) => minDate(min, range.from), changed[0].from),
            toDate: changed.reduce<string | null>((max, range) => maxEnd(max, range.to), changed[0].to),
            requestedByUserId: userId,
            trigger: 'estimate',
          };
          queued = await enqueueReattributionOnClient(client, reattribution);
        }
        await client.query(`UPDATE "SiteUtility" SET status = 'ready', checked_at = now(), next_check_at = now() + interval '7 days', updated_at = clock_timestamp() WHERE site_id = $1`, [siteId]);
      }
      await bumpSiteTimelineRevisionOnClient(client, siteId);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    new SiteRepo().invalidateCache(siteId);
    if (reattribution && queued) logReattributionEnqueued(reattribution, queued);
    return this.getTimeline(siteId, userId);
  }

  async setSitePlanLabel(siteId: string, userId: string, label: string, expectedUtility: string): Promise<SiteTariffsTimelineResponse> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const site = await client.query<{ id: string; rate_country?: string | null }>(
        'SELECT id, rate_country FROM "Site" WHERE id = $1 FOR UPDATE',
        [siteId]
      );
      if (!site.rows[0]) throw new TariffNotFoundError('Site not found');
      assertUsRatePlanEligibility(deriveRatePlanEligibility(site.rows[0].rate_country ?? null));
      if (!(await setPlanLabelOnClient(client, siteId, userId, label, expectedUtility))) throw new UtilityChangedError('Utility changed. Choose a rate plan again.');
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    new SiteRepo().invalidateCache(siteId);
    return this.getTimeline(siteId, userId);
  }

  /**
   * Saves the owner's answers from the rate plan history guide in one transaction: each public
   * rate revision becomes an owner (`manual`) plan, clipped to the fill window minus the owner's
   * own plans, and `openLabel` (only without Tesla versions) becomes the site's plan pick.
   */
  async saveRatePlanHistory(siteId: string, userId: string, expectedUtility: string, revisions: ExpandedRevision[], openLabel: string | null, fixed: FixedComparisonWrite[] = []): Promise<SiteTariffsTimelineResponse> {
    const client = await pool.connect();
    let reattribution: EnqueueReattributionParams | null = null;
    let queued: EnqueuedReattribution | null = null;
    let savedCount = 0;
    try {
      await client.query('BEGIN');
      const siteRes = await client.query<{ timezone: string; rate_country?: string | null }>(
        'SELECT timezone, rate_country FROM "Site" WHERE id = $1 FOR UPDATE',
        [siteId]
      );
      if (!siteRes.rows[0]) throw new TariffNotFoundError('Site not found');
      assertUsRatePlanEligibility(deriveRatePlanEligibility(siteRes.rows[0].rate_country ?? null));
      const today = siteLocalDateString(new Date(), siteRes.rows[0].timezone || 'UTC');
      const utility = await client.query(`SELECT 1 FROM "SiteUtility" WHERE site_id = $1 AND urdb_utility = $2 AND choice <> 'skipped'`, [siteId, expectedUtility]);
      if (!utility.rowCount) throw new UtilityChangedError('Utility changed. Start again.');
      const input = await loadHistoryWindowInput(client, siteId, today);
      const bounds = input && fillWindowBounds(input);
      if (!input || !bounds) throw new TariffValidationError('Your rate plan history is already filled.');
      if (openLabel !== null && bounds.fillThrough !== null) throw new TariffValidationError('Your rate plans changed. Start again.');
      const windowEnd = bounds.fillThrough ?? today;
      const saved: Array<{ from: string; to: string }> = [];
      for (const revision of revisions) {
        const from = revision.from > bounds.historyStart ? revision.from : bounds.historyStart;
        const to = revision.to !== null && revision.to < windowEnd ? revision.to : windowEnd;
        if (from > to) continue;
        for (const piece of uncoveredPieces(from, to, input.manualSpans)) {
          const name = await availableEstimateName(client, siteId, revision.name, piece.from);
          const validated = validateTariffPlanInput({ name, effectiveFrom: piece.from, effectiveTo: piece.to, seasons: revision.seasons }, today);
          const parsedPiece = compileSeasonsToParsedTariff(validated.name, validated.seasons);
          const pieceHash = tariffContentHash(parsedPiece);
          const tariffId = await insertTariffGraph(client, siteId, parsedPiece, 'manual', userId, false, pieceHash);
          const currentSpans = await loadExistingSpans(client, siteId);
          const replacedOriginals = await collectReplacedOriginalsOnClient(client, currentSpans, piece.from, piece.to);
          const selectionId = await insertTariffSelectionOnClient(client, {
            siteId,
            scope: 'actual',
            tariffId,
            effectiveFrom: piece.from,
            effectiveTo: piece.to,
            source: 'manual',
            choiceKind: 'owner',
            candidateKind: 'manual',
            selectedByUserId: userId,
            urdbLabel: revision.label,
            utilityName: expectedUtility,
            revisionStart: revision.revisionStart,
            exportRateProvenance: 'manual',
            selectedContentHash: pieceHash,
          });
          await storeSelectionOriginalsOnClient(client, siteId, 'actual', selectionId, replacedOriginals);
          await applySpanMutationPlan(client, siteId, computeSpanMutations(currentSpans, {
            tariffId,
            source: 'manual',
            effectiveFrom: piece.from,
            effectiveTo: piece.to,
            updatedByUserId: userId,
            ...(selectionId !== null ? { selectionId, choiceKind: 'owner' as const } : {}),
          }));
          await client.query(
            `INSERT INTO "TariffUrdbSource" (tariff_id, site_id, role, urdb_label, start_date, end_date, start_source, revision_start, is_current_estimate) VALUES ($1, $2, 'owner_history', $3, $4::date, $5::date, 'urdb', $6::date, FALSE)`,
            [tariffId, siteId, revision.label, piece.from, piece.to, revision.revisionStart]
          );
          saved.push(piece);
        }
      }
      const kept = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM "TariffEffectivePeriod" p
         LEFT JOIN "TariffSelection" s ON s.id = p.selection_id
         WHERE p.site_id = $1 AND (p.source <> 'estimated' OR s.choice_kind = 'owner')`,
        [siteId]
      );
      if (Number(kept.rows[0]?.count ?? 0) > MAX_EFFECTIVE_PERIODS_PER_SITE) {
        throw new TariffValidationError('That’s more rate plan changes than we can save. Add the older ones in Rate Plans.');
      }
      if (openLabel !== null) {
        if (!(await setPlanLabelOnClient(client, siteId, userId, openLabel, expectedUtility))) throw new UtilityChangedError('Utility changed. Start again.');
      } else if (saved.length) {
        // The site now has a rate plan: rerun the estimate job so the actual timeline is built from it.
        await client.query(`UPDATE "SiteUtility" SET status = 'pending', next_check_at = NULL, updated_at = clock_timestamp() WHERE site_id = $1 AND status = 'needs_plan'`, [siteId]);
      }
      await writeFixedComparisonsOnClient(client, siteId, userId, today, expectedUtility, fixed);
      const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
      savedCount = saved.length;
      const changed: Array<{ from: string; to: string | null }> = [...saved, ...estimateChanges];
      if (changed.length) {
        const params: EnqueueReattributionParams = { siteId, fromDate: changed[0].from, toDate: changed[0].to, requestedByUserId: userId, trigger: 'create' };
        for (const range of changed) {
          params.fromDate = minDate(params.fromDate, range.from);
          params.toDate = maxEnd(params.toDate, range.to);
        }
        reattribution = params;
        queued = await enqueueReattributionOnClient(client, params);
      }
      await bumpSiteTimelineRevisionOnClient(client, siteId);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    new SiteRepo().invalidateCache(siteId);
    if (reattribution && queued) logReattributionEnqueued(reattribution, queued);
    logEvent('info', 'tariff.history.saved', { revisionCount: revisions.length, savedPeriodCount: savedCount, openPlan: openLabel !== null });
    return this.getTimeline(siteId, userId);
  }

  /** Replaces both components: a `null` component deletes its row. Costs are not re-attributed. */
  async saveSystemCosts(siteId: string, userId: string, input: SystemCostsInput): Promise<SiteTariffsTimelineResponse> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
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
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    new SiteRepo().invalidateCache(siteId);
    return this.getTimeline(siteId, userId);
  }

  async getTimeline(siteId: string, viewerUserId: string | null): Promise<SiteTariffsTimelineResponse> {
    return loadTimeline(siteId, viewerUserId);
  }

  async createManualPeriod(
    siteId: string,
    userId: string,
    input: TariffPlanWriteInput
  ): Promise<SiteTariffsTimelineResponse> {
    await createManualPeriod(siteId, userId, input);
    return this.getTimeline(siteId, userId);
  }

  async updatePeriod(
    siteId: string,
    periodId: number,
    userId: string,
    patch: Partial<TariffPlanWriteInput>
  ): Promise<{
    timeline: SiteTariffsTimelineResponse;
    affectedRange: { fromDate: string; toDate: string | null };
  }> {
    const affectedRange = await updatePeriod(siteId, periodId, userId, patch);
    return { timeline: await this.getTimeline(siteId, userId), affectedRange };
  }

  async deleteManualPeriod(
    siteId: string,
    periodId: number,
    userId: string
  ): Promise<{
    timeline: SiteTariffsTimelineResponse;
    removedRange: { fromDate: string; toDate: string | null };
  }> {
    const removedRange = await deleteManualPeriod(siteId, periodId, userId);
    return { timeline: await this.getTimeline(siteId, userId), removedRange };
  }

  async resolveTariffForDate(
    client: Pick<PoolClient, 'query'>,
    siteId: string,
    siteLocalDate: string
  ): Promise<{ tariffs: Tariff[]; schedules: TariffSchedule[] }> {
    const tariffs = (await this.resolveTariffsForDates(client, siteId, [siteLocalDate])).get(siteLocalDate) ?? [];
    const schedules = tariffs[0]?.seasons?.flatMap(s => s.schedules ?? []) ?? [];
    return { tariffs, schedules };
  }

  /**
   * The billing tariff for each site-local date, with one period read and one batched hydrate
   * however many dates are asked: a reattribution chunk resolves its days together.
   * Dates with no plan at all map to an empty list.
   */
  async resolveTariffsForDates(
    client: Pick<PoolClient, 'query'>,
    siteId: string,
    siteLocalDates: readonly string[]
  ): Promise<Map<string, Tariff[]>> {
    const result = new Map<string, Tariff[]>();
    if (siteLocalDates.length === 0) return result;
    const tariffIdByDate = await this.resolveTariffIdsForDates(client, siteId, siteLocalDates);
    const ids = [...new Set([...tariffIdByDate.values()].filter((id): id is number => id !== undefined))];
    const hydrated = await hydrateTariffs(client, ids);
    for (const [date, id] of tariffIdByDate) {
      const tariff = id === undefined ? undefined : hydrated.get(id);
      result.set(date, tariff ? [tariff] : []);
    }
    return result;
  }

  async resolveTariffIdsForDates(
    client: Pick<PoolClient, 'query'>,
    siteId: string,
    siteLocalDates: readonly string[],
    fallback?: { tariffId: number | undefined },
  ): Promise<Map<string, number | undefined>> {
    const periodRes = await client.query<{ id: number; tariff_id: number; effective_from: string; effective_to: string | null }>(
      `SELECT id, tariff_id, effective_from::text AS effective_from, effective_to::text AS effective_to
       FROM "TariffEffectivePeriod" WHERE ${billingOwnerSql()}`,
      [siteId]
    );
    const periods: EffectivePeriodPick[] = periodRes.rows.map(r => ({
      periodId: Number(r.id),
      tariffId: Number(r.tariff_id),
      effectiveFrom: r.effective_from,
      effectiveTo: r.effective_to,
    }));
    // With any effective period, `pickTariffIdForDate` always picks one (gap → most recent prior,
    // before every plan → earliest), so the fallback only applies to a site with no periods.
    let fallbackTariffId: number | undefined;
    if (periods.length === 0 && fallback) {
      fallbackTariffId = fallback.tariffId;
    } else if (periods.length === 0) {
      const current = await client.query<{ id: number }>(
        `SELECT id FROM "Tariff" WHERE ${billingOwnerSql()} AND is_current = TRUE LIMIT 1`,
        [siteId]
      );
      const id = current.rows[0]?.id;
      fallbackTariffId = id === undefined ? undefined : Number(id);
    }
    const tariffIdByDate = new Map<string, number | undefined>();
    for (const date of siteLocalDates) {
      tariffIdByDate.set(date, pickTariffIdForDate(periods, date) ?? fallbackTariffId);
    }
    return tariffIdByDate;
  }

  async createReferencePeriod(
    siteId: string,
    userId: string,
    input: TariffPlanWriteInput
  ): Promise<SiteTariffsTimelineResponse> {
    await createReferencePeriod(siteId, userId, input);
    return this.getTimeline(siteId, userId);
  }

  async updateReferencePeriod(
    siteId: string,
    userId: string,
    periodId: number,
    patch: Partial<TariffPlanWriteInput>
  ): Promise<SiteTariffsTimelineResponse> {
    await updateReferencePeriod(siteId, userId, periodId, patch);
    return this.getTimeline(siteId, userId);
  }

  async deleteReferencePeriod(
    siteId: string,
    periodId: number,
    viewerUserId: string | null = null
  ): Promise<SiteTariffsTimelineResponse> {
    await deleteReferencePeriod(siteId, periodId, viewerUserId);
    return this.getTimeline(siteId, viewerUserId);
  }

  async applySelection(
    siteId: string,
    input: ApplyTariffSelectionInput
  ): Promise<ApplyTariffSelectionResult & { timeline: SiteTariffsTimelineResponse }> {
    const result = await commitSelection(siteId, input.userId, input.scope, (client, site) => {
      const today = siteLocalDateString(new Date(), site.timezone || 'UTC');
      return applyTariffSelectionOnClient(client, siteId, today, input);
    });
    return {
      ...result,
      timeline: await this.getTimeline(siteId, input.userId),
    };
  }

  async commitReviewedSelection(
    siteId: string,
    input: CommitReviewedSelectionInput
  ): Promise<ApplyTariffSelectionResult & { timeline: SiteTariffsTimelineResponse }> {
    const result = await commitReviewedSelection(siteId, input);
    const { userId } = input;
    return {
      ...result,
      timeline: await this.getTimeline(siteId, userId),
    };
  }

  async getSelectionAuditHistory(
    siteId: string,
    scope: TariffSelectionScope,
    viewerUserId: string | null
  ): Promise<SelectionAuditRecord[]> {
    return loadSelectionAuditHistory(siteId, scope, viewerUserId);
  }

  async loadAiHandoffSpans(
    siteId: string,
    viewerUserId: string | null
  ): Promise<{
    actualSpans: ExistingTimelineSpanInput[];
    referenceSpans: ExistingTimelineSpanInput[];
  }> {
    const [actualSpans, referenceSpans] = await Promise.all([
      loadScopeSelectionSpans(pool, siteId, 'actual', viewerUserId),
      loadScopeSelectionSpans(pool, siteId, 'reference', viewerUserId),
    ]);
    return { actualSpans, referenceSpans };
  }

  async commitAiHandoffSelections(
    siteId: string,
    input: HandoffInput
  ): Promise<import('@/features/rate-plans/contracts/tariff-contract').TariffAiHandoffCommitResponse> {
    const result = await applyHandoff(siteId, input);
    return { ...result, timeline: await this.getTimeline(siteId, input.userId) };
  }
}
