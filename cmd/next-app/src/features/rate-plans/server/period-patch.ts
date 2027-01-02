import { insertTariffSelectionOnClient } from './tariff-selection-store';
import type { PoolClient } from 'pg';
import type { TariffSource } from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import type { TariffSeasonInput } from '../contracts/tariff-contract';
import {
  compileSeasonsToParsedTariff, computeSpanMutations, decompileTariffToSeasons,
  isProtectedSpan, TariffValidationError, validateEffectiveDates, validateTariffPlanInput,
  type ExistingSpan, type SpanMutationPlan, type TariffPlanWriteInput,
} from '../domain/tariff-timeline';
import { hydrateTariffs, insertTariffGraph } from './tariff-graph';
import { assertPlanNameAvailable, availableEstimateName } from './tariff-names';
import { TariffNotFoundError } from './tariff-not-found';
import { applySpanMutationPlan } from './tariff-period-store';
import {
  assertLegacyMutationPreservesProtectedSpans, assertPeriodLimit,
  loadTariffHash, loadProtectedPublicPatchMetadata, loadProtectedTeslaSelectionMetadata,
  type ProtectedPublicPatchMetadata,
} from './period-edit';

type PatchContext = {
  scope: 'actual' | 'reference';
  siteId: string;
  userId: string;
  today: string;
  existing: ExistingSpan[];
  target: ExistingSpan;
  patch: Partial<TariffPlanWriteInput>;
};

// Resolve the immutable version before recording the selection. Only actual plans reserve names.
export async function preparePeriodPatch(client: PoolClient, context: PatchContext) {
  const { scope, siteId, userId, today, existing, target, patch } = context;
  const periodId = target.id;
  let targetTariffId = target.tariffId;
  let seasonCount = 0;
  const nextFrom = patch.effectiveFrom ?? target.effectiveFrom;
  const nextTo = patch.effectiveTo !== undefined ? patch.effectiveTo : target.effectiveTo;
  const remaining = existing.filter(s => s.id !== periodId);
  assertLegacyMutationPreservesProtectedSpans(remaining, nextFrom, nextTo);

  let nextContentHash: string | null = null;
  let nextSource: TariffSource = 'manual';
  let protectedPublicMeta: ProtectedPublicPatchMetadata | null = null;
  let protectedTeslaMeta: { candidateKind: 'tesla_sync' | 'restore_tesla'; restoredFromSelectionId: number | null } | null = null;
  if (scope === 'actual' && target.source === 'tesla') {
    if (patch.name !== undefined || patch.seasons !== undefined) {
      throw new TariffValidationError('Tesla-synced rate plans only allow adjusting effective dates');
    }
    nextSource = 'tesla';
    validateEffectiveDates(nextFrom, nextTo, today);
    nextContentHash = await loadTariffHash(client, target.tariffId);
    if (isProtectedSpan(target)) {
      protectedTeslaMeta = await loadProtectedTeslaSelectionMetadata(client, target.selectionId);
    }
  } else if (target.source === 'estimated' && isProtectedSpan(target)) {
    if (patch.name !== undefined || patch.seasons !== undefined) {
      throw new TariffValidationError('Public rate plan selections must be reviewed before changing rates or name.');
    }
    validateEffectiveDates(nextFrom, nextTo, today);
    nextSource = 'estimated';
    protectedPublicMeta = await loadProtectedPublicPatchMetadata(client, target.selectionId, target.tariffId);
    nextContentHash = protectedPublicMeta.contentHash;
  } else {
    const tariffMap = await hydrateTariffs(client, [target.tariffId]);
    const currentTariff = tariffMap.get(target.tariffId);
    if (!currentTariff) throw new TariffNotFoundError('Tariff not found');
    const currentSeasons: TariffSeasonInput[] = decompileTariffToSeasons(currentTariff);
    const currentName = currentTariff.name ?? '';
    const requestedName = patch.name ?? currentName;
    const normalizedName = currentName.trim().toLowerCase();
    const keepsEstimateName = scope === 'actual' && target.source === 'estimated' &&
      requestedName.trim().toLowerCase() === normalizedName;
    const validated = validateTariffPlanInput({
      name: keepsEstimateName ? await availableEstimateName(client, siteId, currentName, nextFrom) : requestedName,
      effectiveFrom: nextFrom,
      effectiveTo: nextTo,
      seasons: patch.seasons ?? currentSeasons,
    }, today);
    seasonCount = validated.seasons.length;
    if (scope === 'actual' && (target.source === 'estimated' || validated.name.trim().toLowerCase() !== normalizedName)) {
      await assertPlanNameAvailable(client, siteId, validated.name, target.tariffId);
    }
    const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
    const newHash = tariffContentHash(parsed);
    nextContentHash = newHash;
    if (target.source === 'estimated' || newHash !== currentTariff.content_hash || validated.name !== currentTariff.name) {
      targetTariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);
    }
  }

  return {
    context, nextFrom, nextTo, targetTariffId, seasonCount, nextSource, nextContentHash,
    protectedPublicMeta, protectedTeslaMeta, remaining,
  };
}

export function recordPeriodSelection(client: PoolClient, prepared: Awaited<ReturnType<typeof preparePeriodPatch>>) {
  const { context: { siteId, scope, userId }, targetTariffId, nextFrom, nextTo, nextSource,
    nextContentHash, protectedPublicMeta, protectedTeslaMeta } = prepared;
  return insertTariffSelectionOnClient(client, {
    siteId, scope, tariffId: targetTariffId, effectiveFrom: nextFrom, effectiveTo: nextTo,
    source: nextSource, choiceKind: 'owner', selectedByUserId: userId,
    candidateKind: nextSource === 'tesla' ? protectedTeslaMeta?.candidateKind ?? 'tesla_sync'
      : nextSource === 'estimated' ? 'public' : 'manual',
    restoredFromSelectionId: protectedTeslaMeta?.restoredFromSelectionId ?? null,
    exportRateProvenance: protectedPublicMeta?.exportRateProvenance ?? (nextSource === 'tesla' ? 'tesla' : 'manual'),
    urdbLabel: protectedPublicMeta?.urdbLabel,
    utilityName: protectedPublicMeta?.utilityName,
    revisionStart: protectedPublicMeta?.revisionStart,
    holidaysUseWeekend: protectedPublicMeta?.holidaysUseWeekend,
    approximationNotes: protectedPublicMeta?.approximationNotes,
    selectedContentHash: nextContentHash,
  });
}

export async function replacePeriod(
  client: PoolClient,
  prepared: Awaited<ReturnType<typeof preparePeriodPatch>>, selectionId: number | null,
) {
  const { scope, siteId, userId, existing, target: { id: periodId } } = prepared.context;
  const { remaining, targetTariffId, nextSource, nextFrom, nextTo } = prepared;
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
  await applySpanMutationPlan(client, siteId, plan, scope);
}
