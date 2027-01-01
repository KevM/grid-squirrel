import type { TariffSource } from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { accountFingerprint, logEvent } from '@/lib/observability';
import type { TariffSeasonInput } from '@/features/rate-plans/contracts/tariff-contract';
import {
  compileSeasonsToParsedTariff,
  computeSpanMutations,
  decompileTariffToSeasons,
  isProtectedSpan,
  TariffValidationError,
  validateEffectiveDates,
  validateTariffPlanInput,
  type SpanMutationPlan,
  type TariffPlanWriteInput,
} from '@/features/rate-plans/domain/tariff-timeline';
import { insertTariffGraph, hydrateTariffs } from './tariff-graph';
import { loadExistingSpans, applySpanMutationPlan } from './tariff-period-store';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { insertTariffSelectionOnClient } from './tariff-selection-store';
import { TariffNotFoundError } from './tariff-not-found';
import {
  editPeriod,
  publicSelectionFields,
  assertCanDeletePeriod,
  assertPeriodLimit,
  assertLegacyMutationPreservesProtectedSpans,
  loadProtectedPublicPatchMetadata,
  type ProtectedPublicPatchMetadata,
} from './period-edit';

export async function createReferencePeriod(
  siteId: string,
  userId: string,
  input: TariffPlanWriteInput
) {
  const { createdPeriodId, newTariffId, validated } = await editPeriod(siteId, async (client, today) => {
    const validated = validateTariffPlanInput(input, today);

    const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
    const newHash = tariffContentHash(parsed);
    const newTariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);

    const existing = await loadExistingSpans(client, siteId, 'reference');
    assertLegacyMutationPreservesProtectedSpans(existing, validated.effectiveFrom, validated.effectiveTo);
    const selectionId = await insertTariffSelectionOnClient(client, {
      siteId,
      scope: 'reference',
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
    const plan = computeSpanMutations(existing, {
      tariffId: newTariffId,
      source: 'manual',
      effectiveFrom: validated.effectiveFrom,
      effectiveTo: validated.effectiveTo,
      updatedByUserId: userId,
      ...(selectionId !== null ? { selectionId, choiceKind: 'owner' as const } : {}),
    });
    assertPeriodLimit(existing, plan);
    const inserted = await applySpanMutationPlan(client, siteId, plan, 'reference');
    const createdPeriodId = inserted.find(row => row.tariffId === newTariffId)?.id ?? inserted.at(-1)?.id ?? 0;
    await applyEstimatesOnClient(client, siteId, today, 'reference');
    return { createdPeriodId, newTariffId, validated };
  });
  logEvent('info', 'tariff.reference_period.created', {
    periodId: createdPeriodId,
    tariffId: newTariffId,
    effectiveFrom: validated.effectiveFrom,
    effectiveTo: validated.effectiveTo,
    seasonCount: validated.seasons.length,
    accountId: accountFingerprint(userId),
  });
}

export async function updateReferencePeriod(
  siteId: string,
  userId: string,
  periodId: number,
  patch: Partial<TariffPlanWriteInput>
) {
  const { targetTariffId, nextFrom, nextTo, seasonCount } = await editPeriod(siteId, async (client, today) => {
    let targetTariffId = 0;
    let seasonCount = 0;
    const existing = await loadExistingSpans(client, siteId, 'reference');
    const target = existing.find(s => s.id === periodId);
    if (!target) throw new TariffNotFoundError('Reference rate plan period not found');

    const nextFrom = patch.effectiveFrom ?? target.effectiveFrom;
    const nextTo = patch.effectiveTo !== undefined ? patch.effectiveTo : target.effectiveTo;
    const remaining = existing.filter(s => s.id !== periodId);
    assertLegacyMutationPreservesProtectedSpans(remaining, nextFrom, nextTo);

    let nextSource: Exclude<TariffSource, 'tesla'> = 'manual';
    let nextContentHash: string | null = null;
    let protectedPublicMeta: ProtectedPublicPatchMetadata | null = null;

    if (target.source === 'estimated' && isProtectedSpan(target)) {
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
      const validated = validateTariffPlanInput({
        name: patch.name ?? currentTariff.name ?? '',
        effectiveFrom: nextFrom,
        effectiveTo: nextTo,
        seasons: patch.seasons ?? currentSeasons,
      }, today);
      seasonCount = validated.seasons.length;

      const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
      const newHash = tariffContentHash(parsed);
      nextContentHash = newHash;
      if (target.source === 'estimated' || newHash !== currentTariff.content_hash || validated.name !== currentTariff.name) {
        targetTariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);
      } else {
        targetTariffId = target.tariffId;
      }
    }

    const selectionId = await insertTariffSelectionOnClient(client, {
      siteId,
      scope: 'reference',
      tariffId: targetTariffId,
      effectiveFrom: nextFrom,
      effectiveTo: nextTo,
      source: nextSource,
      choiceKind: 'owner',
      candidateKind: nextSource === 'estimated' ? 'public' : 'manual',
      selectedByUserId: userId,
      ...(protectedPublicMeta
        ? publicSelectionFields(protectedPublicMeta)
        : {
            exportRateProvenance: 'manual',
          }),
      selectedContentHash: nextContentHash,
    });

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
    await applySpanMutationPlan(client, siteId, plan, 'reference');
    await applyEstimatesOnClient(client, siteId, today, 'reference');
    return { targetTariffId, nextFrom, nextTo, seasonCount };
  });
  logEvent('info', 'tariff.reference_period.updated', {
    periodId,
    tariffId: targetTariffId,
    effectiveFrom: nextFrom,
    effectiveTo: nextTo,
    seasonCount,
    accountId: accountFingerprint(userId),
  });
}

export async function deleteReferencePeriod(
  siteId: string,
  periodId: number,
  viewerUserId: string | null = null
) {
  await editPeriod(siteId, async (client, today) => {
    const target = (await loadExistingSpans(client, siteId, 'reference')).find(row => row.id === periodId);
    assertCanDeletePeriod(target);
    const delRes = await client.query<{ id: number }>(
      'DELETE FROM "TariffReferencePeriod" WHERE site_id = $1 AND id = $2 RETURNING id',
      [siteId, periodId]
    );
    if (delRes.rowCount === 0) throw new TariffNotFoundError('Reference rate plan period not found');
    await applyEstimatesOnClient(client, siteId, today, 'reference');
  });
  logEvent('info', 'tariff.reference_period.deleted', {
    periodId,
    accountId: viewerUserId ? accountFingerprint(viewerUserId) : null,
  });
}
