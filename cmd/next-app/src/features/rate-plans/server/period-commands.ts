import { loadTimeline } from './load-timeline';
import type { TariffSelectionScope } from '@/lib/db-types';
import { createOwnerPeriod } from './period-create';
import { preparePeriodPatch, recordPeriodSelection, replacePeriod } from './period-patch';
import { affectedHistory } from '../domain/affected-history';
import type { PoolClient } from 'pg';
import { accountFingerprint, logEvent } from '@/lib/observability';
import {
  enqueueReattributionOnClient,
  logReattributionEnqueued,
  type EnqueueReattributionParams,
} from './tariff-reattribution-queue';
import { addCalendarDays } from '@/lib/calendar-day';
import {
  TariffValidationError,
  type TariffPlanWriteInput,
} from '@/features/rate-plans/domain/tariff-timeline';
import { loadExistingSpans, applySpanMutationPlan, healVacatedIntervalWithTesla } from './tariff-period-store';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { TariffNotFoundError } from './tariff-not-found';
import { maxEnd, minDate, spanContainsDate } from '../domain/period-dates';
import { collectReplacedOriginalsOnClient, storeSelectionOriginalsOnClient } from './tariff-restoration';
import {
  editPeriod,
  assertCanDeletePeriod,
} from './period-edit';

async function queueAffectedHistory(
  client: PoolClient,
  reattribution: EnqueueReattributionParams,
  estimateChanges: ReadonlyArray<{ from: string; to: string | null }>
) {
  const request = { ...reattribution, ...affectedHistory(estimateChanges, reattribution) };
  const queued = await enqueueReattributionOnClient(client, request);
  return { reattribution: request, queued };
}

export async function createPeriod(
  scope: TariffSelectionScope,
  siteId: string,
  userId: string,
  input: TariffPlanWriteInput
) {
  const { createdPeriodId, newTariffId, validated, reattribution, queued } = await editPeriod(siteId, async (client, today) => {
    const { createdPeriodId, newTariffId, validated } = await createOwnerPeriod(client, scope, siteId, userId, today, input);
    if (scope === 'reference') {
      await applyEstimatesOnClient(client, siteId, today, 'reference');
      return { createdPeriodId, newTariffId, validated, reattribution: null, queued: null };
    }
    const estimateChanges = (await applyEstimatesOnClient(client, siteId, today)).changed;
    // The site now has a rate plan: rerun the estimate job so the actual timeline is built from it.
    await client.query(`UPDATE "SiteUtility" SET status = 'pending', next_check_at = NULL, updated_at = clock_timestamp() WHERE site_id = $1 AND status = 'needs_plan'`, [siteId]);
    const request: EnqueueReattributionParams = {
      siteId, fromDate: validated.effectiveFrom, toDate: validated.effectiveTo, requestedByUserId: userId, trigger: 'create',
    };
    const { reattribution, queued } = await queueAffectedHistory(client, request, estimateChanges);
    return { createdPeriodId, newTariffId, validated, reattribution, queued };
  });
  if (reattribution) logReattributionEnqueued(reattribution, queued);
  logEvent('info', scope === 'actual' ? 'tariff.period.created' : 'tariff.reference_period.created', {
    periodId: createdPeriodId,
    tariffId: newTariffId,
    ...(scope === 'actual' ? { source: 'manual' } : {}),
    effectiveFrom: validated.effectiveFrom,
    effectiveTo: validated.effectiveTo,
    seasonCount: validated.seasons.length,
    accountId: accountFingerprint(userId),
  });
  return loadTimeline(siteId, userId);
}

export async function updatePeriod(
  scope: TariffSelectionScope,
  siteId: string,
  userId: string,
  periodId: number,
  patch: Partial<TariffPlanWriteInput>
) {
  const { nextFrom, nextTo, targetTariffId, source, seasonCount, reattribution, queued } = await editPeriod(siteId, async (client, today) => {
    const existing = await loadExistingSpans(client, siteId, scope);
    const target = existing.find(s => s.id === periodId);
    if (!target) throw new TariffNotFoundError(scope === 'actual' ? 'Rate plan period not found' : 'Reference rate plan period not found');

    const oldFrom = target.effectiveFrom;
    const oldTo = target.effectiveTo;
    const source = target.source;
    const prepared = await preparePeriodPatch(client, {
      scope, siteId, userId, today, existing, target, patch,
    });
    const {
      nextFrom, nextTo, targetTariffId, seasonCount,
    } = prepared;

    const originals = scope === 'actual'
      ? await collectReplacedOriginalsOnClient(client, existing, nextFrom, nextTo)
      : null;
    const selectionId = await recordPeriodSelection(client, prepared);
    if (originals) await storeSelectionOriginalsOnClient(client, siteId, scope, selectionId, originals);
    await replacePeriod(client, prepared, selectionId);

    if (scope === 'reference') {
      await applyEstimatesOnClient(client, siteId, today, 'reference');
      return { nextFrom, nextTo, targetTariffId, source, seasonCount, reattribution: null, queued: null };
    }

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
    return { nextFrom, nextTo, targetTariffId, source, seasonCount, reattribution, queued };
  });
  if (reattribution) logReattributionEnqueued(reattribution, queued);
  logEvent('info', scope === 'actual' ? 'tariff.period.updated' : 'tariff.reference_period.updated', {
    periodId,
    tariffId: targetTariffId,
    ...(scope === 'actual' ? { source } : {}),
    effectiveFrom: nextFrom,
    effectiveTo: nextTo,
    seasonCount,
    accountId: accountFingerprint(userId),
  });
  return loadTimeline(siteId, userId);
}

async function deleteManualPeriod(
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
    const coversToday = afterHeal.some(s => spanContainsDate(s.effectiveFrom, s.effectiveTo, today));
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
}

async function deleteReferencePeriod(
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

export async function deletePeriod(scope: TariffSelectionScope, siteId: string, periodId: number, userId: string) {
  if (scope === 'actual') await deleteManualPeriod(siteId, periodId, userId);
  else await deleteReferencePeriod(siteId, periodId, userId);
  return loadTimeline(siteId, userId);
}
