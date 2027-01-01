import { Temporal } from '@js-temporal/polyfill';
import { unstable_cache } from 'next/cache';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { getCachedHouseholdPatternEntry } from './household-pattern-cache';
import { buildHouseholdPattern, type CachedHouseholdPattern, type HouseholdPattern } from '../domain/household-pattern';
import { GRID_HISTORY_DAYS } from '../domain/load-planning-grid-history';
import { isNextCacheUnavailableError } from '@/lib/next-cache-utils';
import { householdPatternTag } from '@/lib/energy-history/closed-day-cache';

const HOUSEHOLD_PATTERN_REVALIDATE_SECONDS = 60 * 60 * 26;

async function computeHouseholdPatternDirect(
    siteId: string,
    timeZone: string,
    historyStartIso: string,
    historyEndIso: string,
): Promise<HouseholdPattern> {
    const historyStart = new Date(historyStartIso);
    const historyEnd = new Date(historyEndIso);
    const rows = await createEnergyRepo(timeZone).getRawEnergyData(siteId, historyStart, historyEnd);
    return buildHouseholdPattern(rows, timeZone, historyEnd);
}

async function loadHouseholdPatternCrossInstance(
    siteId: string,
    timeZone: string,
    historyEndDateStr: string,
    historyStartIso: string,
    historyEndIso: string,
): Promise<HouseholdPattern> {
    const loader = unstable_cache(
        async () =>
            computeHouseholdPatternDirect(siteId, timeZone, historyStartIso, historyEndIso),
        ['household-pattern', siteId, timeZone, historyEndDateStr],
        {
            tags: [householdPatternTag(siteId)],
            revalidate: HOUSEHOLD_PATTERN_REVALIDATE_SECONDS,
        },
    );
    try {
        return await loader();
    } catch (error) {
        if (!isNextCacheUnavailableError(error)) throw error;
        return computeHouseholdPatternDirect(siteId, timeZone, historyStartIso, historyEndIso);
    }
}

/**
 * Load (and memoise per site-local day) the 28-day household pattern for a site.
 * Uses an in-memory L1 cache backed by Next.js `unstable_cache` across cold starts
 * (invalidated on past-day archive writes), so completed days are read from Postgres
 * at most once per site per day.
 */
export async function loadHouseholdPatternForSite(
    site: { id: string; timezone: string },
    now: Date = new Date(),
): Promise<CachedHouseholdPattern> {
    const historyEndDate = Temporal.Instant.from(now.toISOString())
        .toZonedDateTimeISO(site.timezone)
        .toPlainDate();
    const historyStartDate = historyEndDate.subtract({ days: GRID_HISTORY_DAYS });
    const historyEnd = new Date(historyEndDate.toZonedDateTime({ timeZone: site.timezone }).epochMilliseconds);
    const historyStart = new Date(historyStartDate.toZonedDateTime({ timeZone: site.timezone }).epochMilliseconds);

    return getCachedHouseholdPatternEntry(site.id, historyEnd, now, () =>
        loadHouseholdPatternCrossInstance(
            site.id,
            site.timezone,
            historyEndDate.toString(),
            historyStart.toISOString(),
            historyEnd.toISOString(),
        ),
    );
}
