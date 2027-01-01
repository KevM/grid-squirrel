import { IncompleteTariffAttributionError } from '@/lib/energy-history/incomplete-tariff-attribution';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { siteLocalDateString } from '@/lib/calendar-day';

export async function monthlyUsage(siteId: string, timezone: string, now: Date): Promise<number | null> {
  // History with incomplete tariff attribution cannot provide a trustworthy aggregate yet.
  let rows;
  try { rows = await createEnergyRepo(timezone).getCycleAggregates(siteId, new Date(now.getTime() - 365 * 86400000), now, timezone); }
  catch (error) { if (error instanceof IncompleteTariffAttributionError) return null; throw error; }
  const months = new Map<string, number>();
  for (const row of rows) { const month = siteLocalDateString(row.day, timezone).slice(0, 7); months.set(month, (months.get(month) ?? 0) + Number(row.load_power) / 1000); }
  const values = [...months.values()].sort((a, b) => a - b);
  if (!values.length) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}
