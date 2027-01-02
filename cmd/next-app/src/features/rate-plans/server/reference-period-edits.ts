import { preparePeriodPatch, replacePeriod } from './period-patch';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { accountFingerprint, logEvent } from '@/lib/observability';
import {
  compileSeasonsToParsedTariff,
  computeSpanMutations,
  validateTariffPlanInput,
  type TariffPlanWriteInput,
} from '@/features/rate-plans/domain/tariff-timeline';
import { insertTariffGraph } from './tariff-graph';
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
    const existing = await loadExistingSpans(client, siteId, 'reference');
    const target = existing.find(s => s.id === periodId);
    if (!target) throw new TariffNotFoundError('Reference rate plan period not found');

    const prepared = await preparePeriodPatch(client, {
      scope: 'reference', siteId, userId, today, existing, target, patch,
    });
    const {
      nextFrom, nextTo, targetTariffId, seasonCount, nextSource, nextContentHash, protectedPublicMeta,
    } = prepared;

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

    await replacePeriod(client, prepared, selectionId);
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
