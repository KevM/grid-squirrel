import type { PoolClient } from 'pg';
import type { Tariff, TariffSchedule } from '@/lib/db-types';
import { hydrateTariffs } from './tariff-graph';
import { billingOwnerSql } from '@/lib/utility-service-billing';
import { pickTariffIdForDate, type EffectivePeriodPick } from '../domain/effective-period';

export async function resolveTariffForDate(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  siteLocalDate: string
): Promise<{ tariffs: Tariff[]; schedules: TariffSchedule[] }> {
  const tariffs = (await resolveTariffsForDates(client, siteId, [siteLocalDate])).get(siteLocalDate) ?? [];
  const schedules = tariffs[0]?.seasons?.flatMap(s => s.schedules ?? []) ?? [];
  return { tariffs, schedules };
}

/**
 * The billing tariff for each site-local date, with one period read and one batched hydrate
 * however many dates are asked: a reattribution chunk resolves its days together.
 * Dates with no plan at all map to an empty list.
 */
export async function resolveTariffsForDates(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  siteLocalDates: readonly string[]
): Promise<Map<string, Tariff[]>> {
  const selections = await resolveTariffIdsForDates(client, siteId, siteLocalDates);
  return tariffsByDate(client, selections);
}

/** Projections may already have some immutable versions from the site read. */
export async function tariffsByDate(
  client: Pick<PoolClient, 'query'>,
  selections: ReadonlyMap<string, number | undefined>,
  available: readonly Tariff[] = [],
): Promise<Map<string, Tariff[]>> {
  const loaded = new Map(available.map(tariff => [tariff.id, tariff]));
  const missing = new Set<number>();
  for (const id of selections.values()) {
    if (id !== undefined && !loaded.has(id)) missing.add(id);
  }
  if (missing.size) {
    for (const [id, tariff] of await hydrateTariffs(client, [...missing])) loaded.set(id, tariff);
  }
  const result = new Map<string, Tariff[]>();
  for (const [date, id] of selections) {
    const tariff = id === undefined ? undefined : loaded.get(id);
    result.set(date, tariff ? [tariff] : []);
  }
  return result;
}

export async function resolveTariffIdsForDates(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  siteLocalDates: readonly string[],
  fallback?: { tariffId: number | undefined },
): Promise<Map<string, number | undefined>> {
  if (siteLocalDates.length === 0) return new Map();
  const periodRes = await client.query<{ id: number; tariff_id: number; effective_from: string; effective_to: string | null }>(
    `SELECT id, tariff_id, effective_from::text AS effective_from, effective_to::text AS effective_to
     FROM "TariffEffectivePeriod" WHERE ${billingOwnerSql()}`,
    [siteId]
  );
  const periods: EffectivePeriodPick[] = periodRes.rows.map(r => ({
    periodId: Number(r.id),
    tariffId: Number(r.tariff_id),
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
  }));
  // With any effective period, `pickTariffIdForDate` always picks one (gap → most recent prior,
  // before every plan → earliest), so the fallback only applies to a site with no periods.
  let fallbackTariffId: number | undefined;
  if (periods.length === 0 && fallback) {
    fallbackTariffId = fallback.tariffId;
  } else if (periods.length === 0) {
    const current = await client.query<{ id: number }>(
      `SELECT id FROM "Tariff" WHERE ${billingOwnerSql()} AND is_current = TRUE LIMIT 1`,
      [siteId]
    );
    const id = current.rows[0]?.id;
    fallbackTariffId = id === undefined ? undefined : Number(id);
  }
  const tariffIdByDate = new Map<string, number | undefined>();
  for (const date of siteLocalDates) {
    tariffIdByDate.set(date, pickTariffIdForDate(periods, date) ?? fallbackTariffId);
  }
  return tariffIdByDate;
}
