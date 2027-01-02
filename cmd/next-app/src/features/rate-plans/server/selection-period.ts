import type { PoolClient } from 'pg';
import type { TariffSelectionScope } from '@/lib/db-types';
import {
  computeSpanMutations, MAX_EFFECTIVE_PERIODS_PER_SITE, TariffValidationError, type ExistingSpan,
} from '../domain/tariff-timeline';
import { applySpanMutationPlan, countProtectedResultingSpans } from './tariff-period-store';
import { insertSelectionVerificationOnClient } from './tariff-selection-store';

type Target = Pick<ExistingSpan, 'tariffId' | 'source' | 'effectiveFrom' | 'effectiveTo'> & {
  tariffContentHash: string;
};

export function exactOwnerPeriod(existing: ExistingSpan[], target: Target) {
  return existing.find(span => span.effectiveFrom === target.effectiveFrom && span.effectiveTo === target.effectiveTo
    && span.tariffId === target.tariffId && span.source === target.source && span.choiceKind === 'owner');
}

export async function matchesBillVerification(
  client: PoolClient, target: Target, selectionId: number, userId: string, verifiedAgainstBill: boolean,
): Promise<boolean> {
  const { rows: [verification] } = await client.query<{ verified_by_user_id: string | null }>(
    `SELECT verified_by_user_id FROM "TariffSelectionVerification"
     WHERE selection_id = $1 AND tariff_id = $2 AND tariff_content_hash = $3
       AND effective_from = $4::date AND effective_to IS NOT DISTINCT FROM $5::date`,
    [selectionId, target.tariffId, target.tariffContentHash, target.effectiveFrom, target.effectiveTo]
  );
  return verifiedAgainstBill ? verification?.verified_by_user_id === userId : !verification;
}

/** A verification-only change keeps the period id and does not require repricing history. */
export async function applyOwnerPeriod(
  client: PoolClient,
  context: { siteId: string; scope: TariffSelectionScope; userId: string; verifiedAgainstBill: boolean },
  existing: ExistingSpan[],
  target: Target,
  exact: ExistingSpan | undefined,
  selectionId: number | null,
): Promise<'metadata' | 'layout'> {
  const { siteId, scope, userId, verifiedAgainstBill } = context;
  const { tariffId, tariffContentHash, effectiveFrom, effectiveTo, source } = target;
  if (verifiedAgainstBill && selectionId !== null) {
    await insertSelectionVerificationOnClient(client, {
      selectionId, siteId, scope, tariffId, tariffContentHash, effectiveFrom, effectiveTo, verifiedByUserId: userId,
    });
  }
  if (exact && selectionId !== null) {
    const table = scope === 'actual' ? '"TariffEffectivePeriod"' : '"TariffReferencePeriod"';
    await client.query(
      `UPDATE ${table} SET selection_id = $3, updated_by_user_id = $4 WHERE site_id = $1 AND id = $2`,
      [siteId, exact.id, selectionId, userId]
    );
    return 'metadata';
  }
  const plan = computeSpanMutations(existing, {
    tariffId, source, effectiveFrom, effectiveTo, updatedByUserId: userId,
    ...(selectionId !== null ? { selectionId, choiceKind: 'owner' as const } : {}),
  });
  if (countProtectedResultingSpans(existing, plan) > MAX_EFFECTIVE_PERIODS_PER_SITE) {
    throw new TariffValidationError(`Cannot exceed ${MAX_EFFECTIVE_PERIODS_PER_SITE} effective periods per site`);
  }
  await applySpanMutationPlan(client, siteId, plan, scope);
  return 'layout';
}
