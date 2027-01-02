import type { SiteWithTariffs } from '../db';
import { TeslaRateLimitError } from '../tesla-fleet-errors';
import type { TeslaClient } from '../tesla-client';
import type { SoeHistoryEntry } from '../tesla-fleet-contract';
import { splitAtSiteMidnight } from './import-planner';
import { historyContext, transformEnergyPoints, type EnergyDataRow } from './energy-transformer';

export async function fetchHistoryRange(
    client: Pick<TeslaClient, 'getEnergyHistory' | 'getSoeHistory'>,
    site: SiteWithTariffs,
    start: Date,
    end: Date,
    period: string,
    options: { requireSoe?: boolean },
): Promise<EnergyDataRow[]> {
    const allRows: EnergyDataRow[] = [];

    const floor = site.fresh_history_start;
    if (floor && start < floor) start = floor;
    if (start >= end) return [];
    // One request per site-local day: Tesla returns the whole calendar day for
    // any request inside it, so fixed 24h chunks fetched the 25-hour DST
    // fall-back day twice and produced duplicate timestamps in one batch.
    for (const { start: chunkStart, end: chunkEnd } of splitAtSiteMidnight({ start, end }, site.timezone)) {
        const [history, soeHistory] = await Promise.all([
            client.getEnergyHistory(site.id, chunkStart, chunkEnd, period, site.timezone),
            client.getSoeHistory(site.id, chunkStart, chunkEnd, period, site.timezone)
                .catch(error => {
                    if (options.requireSoe || error instanceof TeslaRateLimitError) throw error;
                    console.warn(`[Importer] SOE history fetch failed for ${site.id} (${chunkStart.toISOString()}-${chunkEnd.toISOString()})`, error);
                    return [] as SoeHistoryEntry[];
                })
        ]);

        if (history && history.length > 0) {
            // Tesla can return the entire day. Filter both streams before
            // nearest-SOC matching so even the first reading has no old input.
            const eligible = (point: { timestamp: string }) => !floor || new Date(point.timestamp) >= floor;
            allRows.push(...transformEnergyPoints(
                floor ? history.filter(eligible) : history,
                floor ? soeHistory.filter(eligible) : soeHistory,
                historyContext(site),
            ));
        }
    }
    return allRows;
}
