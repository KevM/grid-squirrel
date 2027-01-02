import type { PoolClient } from 'pg';
import type { TariffSelectionScope } from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import {
  compileSeasonsToParsedTariff, computeSpanMutations, validateTariffPlanInput,
  type NewSpanRow, type TariffPlanWriteInput,
} from '../domain/tariff-timeline';
import { assertPlanNameAvailable } from './tariff-names';
import { insertTariffGraph } from './tariff-graph';
import { loadExistingSpans, applySpanMutationPlan } from './tariff-period-store';
import { insertTariffSelectionOnClient } from './tariff-selection-store';
import { collectReplacedOriginalsOnClient, storeSelectionOriginalsOnClient } from './tariff-restoration';
import { assertLegacyMutationPreservesProtectedSpans, assertPeriodLimit } from './period-edit';

/** Append the version and owner selection under the caller's site lock. */
export async function createOwnerPeriod(
  client: PoolClient, scope: TariffSelectionScope, siteId: string, userId: string, today: string, input: TariffPlanWriteInput,
) {
  const validated = validateTariffPlanInput(input, today);
  if (scope === 'actual') await assertPlanNameAvailable(client, siteId, validated.name, null);

  const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
  const newHash = tariffContentHash(parsed);
  const newTariffId = await insertTariffGraph(client, siteId, parsed, 'manual', userId, false, newHash);

  const existing = await loadExistingSpans(client, siteId, scope);
  assertLegacyMutationPreservesProtectedSpans(existing, validated.effectiveFrom, validated.effectiveTo);
  const replacedOriginals = scope === 'actual'
    ? await collectReplacedOriginalsOnClient(client, existing, validated.effectiveFrom, validated.effectiveTo)
    : [];
  const selectionId = await insertTariffSelectionOnClient(client, {
    siteId,
    scope,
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
  if (scope === 'actual') await storeSelectionOriginalsOnClient(client, siteId, scope, selectionId, replacedOriginals);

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
  const inserted = await applySpanMutationPlan(client, siteId, plan, scope);
  const created = scope === 'reference' ? inserted.find(row => row.tariffId === newTariffId) : undefined;
  return { validated, newTariffId, createdPeriodId: created?.id ?? inserted.at(-1)?.id ?? 0 };
}
