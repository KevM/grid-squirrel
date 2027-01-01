import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { logEvent } from '@/lib/observability';
import { fillWindowBounds, loadHistoryWindowInput, uncoveredPieces } from '@/features/rate-plans/server/urdb/history-window';
import type { ExpandedRevision } from '@/features/rate-plans/server/urdb/history-expand';
import { assertUsRatePlanEligibility, deriveRatePlanEligibility, UtilityChangedError } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { compileSeasonsToParsedTariff, computeSpanMutations, MAX_EFFECTIVE_PERIODS_PER_SITE, TariffValidationError, validateTariffPlanInput } from '@/features/rate-plans/domain/tariff-timeline';
import { insertTariffGraph } from './tariff-graph';
import { loadExistingSpans, applySpanMutationPlan } from './tariff-period-store';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { availableEstimateName } from './tariff-names';
import { bumpSiteTimelineRevisionOnClient, insertTariffSelectionOnClient } from './tariff-selection-store';
import { TariffNotFoundError } from './tariff-not-found';
import { collectReplacedOriginalsOnClient, storeSelectionOriginalsOnClient } from './tariff-restoration';
import { writeFixedComparisonsOnClient, type FixedComparisonWrite } from './fixed-comparisons';

import { setPlanLabelOnClient } from './write-site-utility';
import { writeUtilityChange } from './utility-transaction';

export async function writeRateHistory(
  siteId: string, userId: string, expectedUtility: string, revisions: ExpandedRevision[],
  openLabel: string | null, fixed: FixedComparisonWrite[],
) {
  let savedCount = 0;
  await writeUtilityChange(siteId, userId, 'create', async client => {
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
      await bumpSiteTimelineRevisionOnClient(client, siteId);
    } else if (saved.length) {
      // The site now has a rate plan: rerun the estimate job so the actual timeline is built from it.
      await client.query(`UPDATE "SiteUtility" SET status = 'pending', next_check_at = NULL, updated_at = clock_timestamp() WHERE site_id = $1 AND status = 'needs_plan'`, [siteId]);
    }
    await writeFixedComparisonsOnClient(client, siteId, userId, today, expectedUtility, fixed);
    const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
    savedCount = saved.length;
    return { changed: true, ranges: [...saved, ...estimateChanges] };
  });
  logEvent('info', 'tariff.history.saved', { revisionCount: revisions.length, savedPeriodCount: savedCount, openPlan: openLabel !== null });
}
