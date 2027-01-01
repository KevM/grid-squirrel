import { billingOwnerSql } from '@/lib/utility-service-billing';
import type { PoolClient } from 'pg';
import type { TariffSelectionChoiceKind, TariffSelectionScope, TariffSource } from '@/lib/db-types';
import { addCalendarDays } from '@/lib/calendar-day';
import { isProtectedSpan, type ExistingSpan, type SpanMutationPlan } from '@/features/rate-plans/domain/tariff-timeline';

// Only the scope chooses an identifier. All site and period values stay parameterized.
function periodTable(scope: TariffSelectionScope) {
  return scope === 'actual' ? '"TariffEffectivePeriod"' : '"TariffReferencePeriod"';
}

export async function loadExistingSpans(
  client: Pick<PoolClient, 'query'>, siteId: string, scope: TariffSelectionScope = 'actual'
): Promise<ExistingSpan[]> {
  const res = await client.query<{
    id: number;
    tariff_id: number;
    source: TariffSource;
    effective_from: string;
    effective_to: string | null;
    updated_by_user_id: string | null;
    selection_id?: number | null;
    choice_kind?: TariffSelectionChoiceKind | null;
  }>(
    `SELECT p.id, p.tariff_id, p.source, p.effective_from::text, p.effective_to::text, p.updated_by_user_id,
            p.selection_id,
            (SELECT s.choice_kind FROM "TariffSelection" s WHERE s.id = p.selection_id) AS choice_kind
     FROM ${periodTable(scope)} p
     WHERE ${billingOwnerSql('p')}
     ORDER BY effective_from ASC, id ASC`,
    [siteId]
  );
  return res.rows.map(r => ({
    id: Number(r.id),
    tariffId: Number(r.tariff_id),
    source: r.source,
    effectiveFrom: r.effective_from.slice(0, 10),
    effectiveTo: r.effective_to ? r.effective_to.slice(0, 10) : null,
    updatedByUserId: r.updated_by_user_id,
    ...(r.selection_id !== undefined ? { selectionId: r.selection_id === null ? null : Number(r.selection_id) } : {}),
    ...(r.choice_kind ? { choiceKind: r.choice_kind } : {}),
  }));
}

export async function applySpanMutationPlan(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  plan: SpanMutationPlan,
  scope: TariffSelectionScope = 'actual'
): Promise<Array<{ id: number; tariffId: number; source: TariffSource }>> {
  if (plan.deleteIds.length > 0) {
    await client.query(
      `DELETE FROM ${periodTable(scope)} WHERE site_id = $1 AND id = ANY($2::int[])`,
      [siteId, plan.deleteIds]
    );
  }
  const inserted: Array<{ id: number; tariffId: number; source: TariffSource }> = [];
  for (const row of plan.inserts) {
    const res = await client.query<{ id: number }>(
      `INSERT INTO ${periodTable(scope)}(site_id, tariff_id, effective_from, effective_to, source, updated_by_user_id, selection_id)
       VALUES ($1, $2, $3::date, $4::date, $5, $6, $7) RETURNING id`,
      [siteId, row.tariffId, row.effectiveFrom, row.effectiveTo, row.source, row.updatedByUserId, row.selectionId ?? null]
    );
    inserted.push({ id: Number(res.rows[0]?.id ?? 0), tariffId: row.tariffId, source: row.source });
  }
  return inserted;
}

export async function recomputeIsCurrentTariff(
  client: PoolClient,
  siteId: string,
  todaySiteLocal: string
): Promise<number | null> {
  const active = await client.query<{ tariff_id: number }>(
    `SELECT tariff_id FROM "TariffEffectivePeriod"
     WHERE site_id = $1 AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)
     ORDER BY effective_from DESC LIMIT 1`,
    [siteId, todaySiteLocal]
  );
  // In a gap, price from the nearest earlier plan, and before the first plan from the earliest:
  // the same policy as resolveTariffForDate. Never a plan that has not started.
  const fallback = active.rows[0]?.tariff_id
    ?? (await client.query<{ tariff_id: number }>(
      `SELECT tariff_id FROM "TariffEffectivePeriod"
       WHERE site_id = $1 AND effective_to IS NOT NULL AND effective_to < $2::date
       ORDER BY effective_to DESC LIMIT 1`,
      [siteId, todaySiteLocal]
    )).rows[0]?.tariff_id
    ?? (await client.query<{ tariff_id: number }>(
      'SELECT tariff_id FROM "TariffEffectivePeriod" WHERE site_id = $1 ORDER BY effective_from ASC LIMIT 1',
      [siteId]
    )).rows[0]?.tariff_id
    ?? null;
  if (fallback === null) {
    // No period left (the last plan was deleted): nothing may stay current, or reads and archive
    // writes would keep pricing from a plan that is gone from the history. The tariff rows stay.
    await client.query('UPDATE "Tariff" SET is_current = FALSE WHERE site_id = $1 AND is_current = TRUE', [siteId]);
    return null;
  }
  // Demote before promoting so non-deferrable partial unique index tariff_current_uidx never trips on scan order.
  await client.query(
    'UPDATE "Tariff" SET is_current = FALSE WHERE site_id = $1 AND is_current = TRUE AND id <> $2',
    [siteId, fallback]
  );
  await client.query(
    'UPDATE "Tariff" SET is_current = TRUE WHERE id = $1 AND is_current = FALSE',
    [fallback]
  );
  return Number(fallback);
}

export async function healVacatedIntervalWithTesla(
  client: PoolClient,
  siteId: string,
  vacatedFrom: string,
  vacatedTo: string | null
): Promise<void> {
  const spans = await loadExistingSpans(client, siteId);
  const left = spans.find(s => s.effectiveTo === addCalendarDays(vacatedFrom, -1));
  const right = vacatedTo !== null ? spans.find(s => s.effectiveFrom === addCalendarDays(vacatedTo, 1)) : undefined;

  const canHealLeft = left?.source === 'tesla' && !isProtectedSpan(left);
  const canHealRight = right?.source === 'tesla' && !isProtectedSpan(right);

  const neighbor = canHealLeft ? left : canHealRight ? right : undefined;
  if (!neighbor) return;
  const mergeBoth = canHealLeft && canHealRight && left.tariffId === right.tariffId;
  await applySpanMutationPlan(client, siteId, {
    deleteIds: mergeBoth ? [left.id, right.id] : [neighbor.id],
    inserts: [{
      tariffId: neighbor.tariffId,
      source: 'tesla',
      effectiveFrom: canHealLeft ? left.effectiveFrom : vacatedFrom,
      effectiveTo: mergeBoth ? right.effectiveTo : canHealLeft ? vacatedTo : neighbor.effectiveTo,
      updatedByUserId: neighbor.updatedByUserId,
      selectionId: neighbor.selectionId,
      choiceKind: neighbor.choiceKind,
    }],
  });
}

export function countProtectedResultingSpans(existing: ExistingSpan[], plan: SpanMutationPlan): number {
  const retainedCount = existing.filter(row => !plan.deleteIds.includes(row.id) && (row.source !== 'estimated' || isProtectedSpan(row))).length;
  const insertedCount = plan.inserts.filter(row => row.source !== 'estimated' || isProtectedSpan(row)).length;
  return retainedCount + insertedCount;
}
