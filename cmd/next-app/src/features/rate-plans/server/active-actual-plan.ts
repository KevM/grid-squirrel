import { spanContainsDate } from '../domain/period-dates';
import type { PoolClient } from 'pg';
import type { TariffSource } from '@/lib/db-types';
import type { TariffSeasonInput } from '../contracts/tariff-contract';
import { projectTariffSchedule } from '../domain/tariff-schedules';
import { loadScopePeriodRows } from './selection-spans';
import { hydrateTariffs } from './tariff-graph';

/** The actual plan that covers a date, with the fields the Sync to Tesla service needs. */
export interface ActiveActualPlan {
  tariffId: number;
  selectionId: number | null;
  source: TariffSource;
  name: string;
  seasons: TariffSeasonInput[];
  /** True when the plan has rules for specific weekdays that `seasons` (Monday and Saturday) cannot show. */
  daySpecific: boolean;
}

/**
 * The actual plan covering `today`, or null when none covers it (no fallback to a neighbouring plan).
 * Read through `client` when the caller holds the Site lock.
 */
export async function loadActiveActualPlanOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  today: string
): Promise<ActiveActualPlan | null> {
  const rows = await loadScopePeriodRows(client, siteId, 'actual');
  const row = rows.find(r =>
    spanContainsDate(r.effective_from.slice(0, 10), r.effective_to?.slice(0, 10) ?? null, today)
  );
  if (!row) return null;
  const tariffId = Number(row.tariff_id);
  const tariff = (await hydrateTariffs(client, [tariffId])).get(tariffId);
  if (!tariff) return null;
  return {
    tariffId,
    selectionId: row.selection_id === null || row.selection_id === undefined ? null : Number(row.selection_id),
    source: row.source,
    name: row.name || 'Rate Plan',
    ...projectTariffSchedule(tariff),
  };
}
