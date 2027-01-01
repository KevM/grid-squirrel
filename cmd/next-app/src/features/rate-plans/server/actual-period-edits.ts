import type { PoolClient } from 'pg';
import type { TariffSource } from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { accountFingerprint, logEvent } from '@/lib/observability';
import {
  enqueueReattributionOnClient,
  logReattributionEnqueued,
  type EnqueueReattributionParams,
} from './tariff-reattribution-queue';
import type { TariffSeasonInput } from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays } from '@/lib/calendar-day';
import {
  compileSeasonsToParsedTariff,
  computeSpanMutations,
  decompileTariffToSeasons,
  isProtectedSpan,
  TariffValidationError,
  validateEffectiveDates,
  validateTariffPlanInput,
  type NewSpanRow,
  type SpanMutationPlan,
  type TariffPlanWriteInput,
} from '@/features/rate-plans/domain/tariff-timeline';
import { insertTariffGraph, hydrateTariffs } from './tariff-graph';
import { loadExistingSpans, applySpanMutationPlan, healVacatedIntervalWithTesla } from './tariff-period-store';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { assertPlanNameAvailable, availableEstimateName } from './tariff-names';
import { insertTariffSelectionOnClient } from './tariff-selection-store';
import { TariffNotFoundError } from './tariff-not-found';
import { maxEnd, minDate } from '../domain/period-dates';
import { collectReplacedOriginalsOnClient, storeSelectionOriginalsOnClient } from './tariff-restoration';
import {
  editPeriod,
  publicSelectionFields,
  assertCanDeletePeriod,
  assertPeriodLimit,
  assertLegacyMutationPreservesProtectedSpans,
  loadProtectedTeslaSelectionMetadata,
  loadProtectedPublicPatchMetadata,
  type ProtectedPublicPatchMetadata,
} from './period-edit';

async function queueAffectedHistory(
  client: PoolClient,
  reattribution: EnqueueReattributionParams,
  estimateChanges: ReadonlyArray<{ from: string; to: string | null }>
) {
  for (const range of estimateChanges) {
    reattribution.fromDate = minDate(reattribution.fromDate, range.from);
    reattribution.toDate = maxEnd(reattribution.toDate, range.to);
  }
  const queued = await enqueueReattributionOnClient(client, reattribution);
  return { reattribution, queued };
}

export async function createManualPeriod(
  siteId: string,
  userId: string,
  input: TariffPlanWriteInput
) {
  const { createdPeriodId, newTariffId, validated, reattribution, queued } = await editPeriod(siteId, async (client, today) => {
    const validated = validateTariffPlanInput(input, today);
    await assertPlanNameAvailable(client, siteId, validated.name, null);

    const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
    const newHash = tariffContentHash(parsed);
    const newTariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);

    const existing = await loadExistingSpans(client, siteId);
    assertLegacyMutationPreservesProtectedSpans(existing, validated.effectiveFrom, validated.effectiveTo);
    const replacedOriginals = await collectReplacedOriginalsOnClient(client, existing, validated.effectiveFrom, validated.effectiveTo);
    const selectionId = await insertTariffSelectionOnClient(client, {
      siteId,
      scope: 'actual',
      tariffId: newTariffId,
      effectiveFrom: validated.effectiveFrom,
      effectiveTo: validated.effectiveTo,
      source: 'manual',
      choiceKind: 'owner',
      candidateKind: 'manual',
      selectedByUserId: userId,
      exportRateProvenance: 'manual',
      selectedContentHash: newHash,
    });
    await storeSelectionOriginalsOnClient(client, siteId, 'actual', selectionId, replacedOriginals);

    const incoming: NewSpanRow = {
      tariffId: newTariffId,
      source: 'manual',
      effectiveFrom: validated.effectiveFrom,
      effectiveTo: validated.effectiveTo,
      updatedByUserId: userId,
      ...(selectionId !== null ? { selectionId, choiceKind: 'owner' as const } : {}),
    };
    const plan = computeSpanMutations(existing, incoming);
    assertPeriodLimit(existing, plan);
    const inserted = await applySpanMutationPlan(client, siteId, plan);
    const createdPeriodId = inserted.at(-1)?.id ?? 0;
    const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
    // The site now has a rate plan: rerun the estimate job so the actual timeline is built from it.
    await client.query(`UPDATE "SiteUtility" SET status = 'pending', next_check_at = NULL, updated_at = clock_timestamp() WHERE site_id = $1 AND status = 'needs_plan'`, [siteId]);
    const request: EnqueueReattributionParams = {
      siteId, fromDate: validated.effectiveFrom, toDate: validated.effectiveTo, requestedByUserId: userId, trigger: 'create',
    };
    const { reattribution, queued } = await queueAffectedHistory(client, request, estimateChanges);
    return { createdPeriodId, newTariffId, validated, reattribution, queued };
  });
  logReattributionEnqueued(reattribution, queued);
  logEvent('info', 'tariff.period.created', {
    periodId: createdPeriodId,
    tariffId: newTariffId,
    source: 'manual',
    effectiveFrom: validated.effectiveFrom,
    effectiveTo: validated.effectiveTo,
    seasonCount: validated.seasons.length,
    accountId: accountFingerprint(userId),
  });
}

export async function updatePeriod(
  siteId: string,
  periodId: number,
  userId: string,
  patch: Partial<TariffPlanWriteInput>
) {
  const { oldFrom, oldTo, nextFrom, nextTo, targetTariffId, source, seasonCount, reattribution, queued } = await editPeriod(siteId, async (client, today) => {
    let targetTariffId = 0;
    let seasonCount = 0;
    const existing = await loadExistingSpans(client, siteId);
    const target = existing.find(s => s.id === periodId);
    if (!target) throw new TariffNotFoundError('Rate plan period not found');

    const oldFrom = target.effectiveFrom;
    const oldTo = target.effectiveTo;
    const source = target.source;
    const nextFrom = patch.effectiveFrom ?? target.effectiveFrom;
    const nextTo = patch.effectiveTo !== undefined ? patch.effectiveTo : target.effectiveTo;
    const remaining = existing.filter(s => s.id !== periodId);
    assertLegacyMutationPreservesProtectedSpans(remaining, nextFrom, nextTo);

    let nextContentHash: string | null = null;
    let nextSource: TariffSource = target.source === 'estimated' ? 'manual' : target.source;
    let protectedPublicMeta: ProtectedPublicPatchMetadata | null = null;
    let protectedTeslaMeta: { candidateKind: 'tesla_sync' | 'restore_tesla'; restoredFromSelectionId: number | null } | null = null;
    if (target.source === 'tesla') {
      if (patch.name !== undefined || patch.seasons !== undefined) {
        throw new TariffValidationError('Tesla-synced rate plans only allow adjusting effective dates');
      }
      validateEffectiveDates(nextFrom, nextTo, today);
      targetTariffId = target.tariffId;
      const hashRes = await client.query<{ content_hash: string | null }>(
        'SELECT content_hash FROM "Tariff" WHERE id = $1',
        [target.tariffId]
      );
      nextContentHash = hashRes.rows[0]?.content_hash ?? null;
      if (isProtectedSpan(target)) {
        protectedTeslaMeta = await loadProtectedTeslaSelectionMetadata(client, target.selectionId);
      }
    } else if (target.source === 'estimated' && isProtectedSpan(target)) {
      if (patch.name !== undefined || patch.seasons !== undefined) {
        throw new TariffValidationError('Public rate plan selections must be reviewed before changing rates or name.');
      }
      validateEffectiveDates(nextFrom, nextTo, today);
      targetTariffId = target.tariffId;
      nextSource = 'estimated';
      protectedPublicMeta = await loadProtectedPublicPatchMetadata(client, target.selectionId, target.tariffId);
      nextContentHash = protectedPublicMeta.contentHash;
    } else {
      const tariffMap = await hydrateTariffs(client, [target.tariffId]);
      const currentTariff = tariffMap.get(target.tariffId);
      if (!currentTariff) throw new TariffNotFoundError('Tariff not found');
      const currentSeasons: TariffSeasonInput[] = decompileTariffToSeasons(currentTariff);
      const keepsEstimateName = target.source === 'estimated' &&
        (patch.name ?? currentTariff.name ?? '').trim().toLowerCase() === (currentTariff.name ?? '').trim().toLowerCase();
      const validated = validateTariffPlanInput({
        name: keepsEstimateName ? await availableEstimateName(client, siteId, currentTariff.name ?? '', nextFrom) : patch.name ?? currentTariff.name ?? '',
        effectiveFrom: nextFrom,
        effectiveTo: nextTo,
        seasons: patch.seasons ?? currentSeasons,
      }, today);
      seasonCount = validated.seasons.length;
      if (target.source === 'estimated' || validated.name.trim().toLowerCase() !== (currentTariff.name ?? '').trim().toLowerCase()) {
        await assertPlanNameAvailable(client, siteId, validated.name, target.tariffId);
      }
      const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
      const newHash = tariffContentHash(parsed);
      nextContentHash = newHash;
      if (target.source === 'estimated' || newHash !== currentTariff.content_hash || validated.name !== currentTariff.name) {
        targetTariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);
      } else {
        targetTariffId = target.tariffId;
      }
    }

    const replacedOriginals = await collectReplacedOriginalsOnClient(client, existing, nextFrom, nextTo);
    const selectionId = await insertTariffSelectionOnClient(client, {
      siteId,
      scope: 'actual',
      tariffId: targetTariffId,
      effectiveFrom: nextFrom,
      effectiveTo: nextTo,
      source: nextSource,
      choiceKind: 'owner',
      candidateKind: nextSource === 'tesla'
        ? (protectedTeslaMeta?.candidateKind ?? 'tesla_sync')
        : nextSource === 'estimated'
          ? 'public'
          : 'manual',
      selectedByUserId: userId,
      restoredFromSelectionId: protectedTeslaMeta?.restoredFromSelectionId ?? null,
      ...(protectedPublicMeta
        ? publicSelectionFields(protectedPublicMeta)
        : {
            exportRateProvenance: nextSource === 'tesla' ? 'tesla' : 'manual',
          }),
      selectedContentHash: nextContentHash,
    });
    await storeSelectionOriginalsOnClient(client, siteId, 'actual', selectionId, replacedOriginals);

    const mutationPlan = computeSpanMutations(remaining, {
      tariffId: targetTariffId,
      source: nextSource,
      effectiveFrom: nextFrom,
      effectiveTo: nextTo,
      updatedByUserId: userId,
      ...(selectionId !== null ? { selectionId, choiceKind: 'owner' as const } : {}),
    });
    const plan: SpanMutationPlan = {
      deleteIds: [periodId, ...mutationPlan.deleteIds],
      inserts: mutationPlan.inserts,
    };
    assertPeriodLimit(existing, plan);
    await applySpanMutationPlan(client, siteId, plan);

    // If shrinking vacated dates adjacent to a 'tesla' span, heal/extend that tesla span cleanly.
    // Bound each vacated interval to the original period so dates it never covered
    // (already preserved as Tesla fragments) are not re-extended into an overlap.
    // Only manual edits heal: for a Tesla edit the replacement span would be found as its own
    // Tesla neighbour and restore the dates the user just changed.
    if (source === 'manual' && oldFrom < nextFrom) {
      const dayBeforeNext = addCalendarDays(nextFrom, -1);
      const vacatedTo = oldTo !== null ? minDate(oldTo, dayBeforeNext) : dayBeforeNext;
      await healVacatedIntervalWithTesla(client, siteId, oldFrom, vacatedTo);
    }
    if (source === 'manual' && nextTo !== null && (oldTo === null || oldTo > nextTo)) {
      const dayAfterNext = addCalendarDays(nextTo, 1);
      const vacatedFrom = dayAfterNext > oldFrom ? dayAfterNext : oldFrom;
      await healVacatedIntervalWithTesla(client, siteId, vacatedFrom, oldTo);
    }

    const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
    const request: EnqueueReattributionParams = {
      siteId,
      fromDate: minDate(oldFrom, nextFrom),
      toDate: maxEnd(oldTo, nextTo),
      requestedByUserId: userId,
      trigger: 'update',
    };
    const { reattribution, queued } = await queueAffectedHistory(client, request, estimateChanges);
    return { oldFrom, oldTo, nextFrom, nextTo, targetTariffId, source, seasonCount, reattribution, queued };
  });
  logReattributionEnqueued(reattribution, queued);
  logEvent('info', 'tariff.period.updated', {
    periodId,
    tariffId: targetTariffId,
    source,
    effectiveFrom: nextFrom,
    effectiveTo: nextTo,
    seasonCount,
    accountId: accountFingerprint(userId),
  });
  return { fromDate: minDate(oldFrom, nextFrom), toDate: maxEnd(oldTo, nextTo) };
}

export async function deleteManualPeriod(
  siteId: string,
  periodId: number,
  userId: string
) {
  const { removedFrom, removedTo, tariffId, reattribution, queued } = await editPeriod(siteId, async (client, today) => {
    const existing = await loadExistingSpans(client, siteId);
    const target = existing.find(s => s.id === periodId);
    if (!target) throw new TariffNotFoundError('Rate plan period not found');
    assertCanDeletePeriod(target);
    if (target.source === 'tesla') {
      throw new TariffValidationError('Only custom rate plan periods can be deleted');
    }

    const removedFrom = target.effectiveFrom;
    const removedTo = target.effectiveTo;
    const tariffId = target.tariffId;

    await client.query('DELETE FROM "TariffEffectivePeriod" WHERE site_id = $1 AND id = $2', [siteId, periodId]);
    await healVacatedIntervalWithTesla(client, siteId, removedFrom, removedTo);

    // Ensure today stays covered if a Tesla fallback tariff exists and today became uncovered.
    const afterHeal = await loadExistingSpans(client, siteId);
    const coversToday = afterHeal.some(s => s.effectiveFrom <= today && (s.effectiveTo === null || s.effectiveTo >= today));
    if (!coversToday) {
      const latestTesla = await client.query<{ id: number }>(
        `SELECT id FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' ORDER BY id DESC LIMIT 1`,
        [siteId]
      );
      if (latestTesla.rows[0]) {
        const nextSpan = afterHeal.find(s => s.effectiveFrom > today);
        await applySpanMutationPlan(client, siteId, {
          deleteIds: [],
          inserts: [{
            tariffId: Number(latestTesla.rows[0].id),
            source: 'tesla',
            effectiveFrom: today,
            effectiveTo: nextSpan ? addCalendarDays(nextSpan.effectiveFrom, -1) : null,
            updatedByUserId: null,
          }],
        });
      }
    }

    const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
    const request: EnqueueReattributionParams = {
      siteId, fromDate: removedFrom, toDate: removedTo, requestedByUserId: userId, trigger: 'delete',
    };
    const { reattribution, queued } = await queueAffectedHistory(client, request, estimateChanges);
    return { removedFrom, removedTo, tariffId, reattribution, queued };
  });
  logReattributionEnqueued(reattribution, queued);
  logEvent('info', 'tariff.period.deleted', {
    periodId,
    tariffId,
    source: 'manual',
    effectiveFrom: removedFrom,
    effectiveTo: removedTo,
    accountId: accountFingerprint(userId),
  });
  return { fromDate: removedFrom, toDate: removedTo };
}
