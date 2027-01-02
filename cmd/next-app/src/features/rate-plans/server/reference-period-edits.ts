import { createOwnerPeriod } from './period-create';
import { preparePeriodPatch, recordPeriodSelection, replacePeriod } from './period-patch';
import { accountFingerprint, logEvent } from '@/lib/observability';
import {
  type TariffPlanWriteInput,
} from '@/features/rate-plans/domain/tariff-timeline';
import { loadExistingSpans } from './tariff-period-store';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { TariffNotFoundError } from './tariff-not-found';
import {
  editPeriod,
  assertCanDeletePeriod,
} from './period-edit';

export async function createReferencePeriod(
  siteId: string,
  userId: string,
  input: TariffPlanWriteInput
) {
  const { createdPeriodId, newTariffId, validated } = await editPeriod(siteId, async (client, today) => {
    const { createdPeriodId, newTariffId, validated } = await createOwnerPeriod(client, 'reference', siteId, userId, today, input);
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
      nextFrom, nextTo, targetTariffId, seasonCount,
    } = prepared;

    const selectionId = await recordPeriodSelection(client, prepared);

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
