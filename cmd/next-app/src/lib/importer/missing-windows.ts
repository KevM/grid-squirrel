import { pool } from '../db';
import { getSiteMidnight } from '../date-utils';
import { CompactHistoryStore } from '../energy-history/compact-history-store';
import { DAY_GAP_HEAL_DAYS } from '../energy-history/day-attribution';
import type { DailyCoverageStat } from '../energy-repo';
import { createEnergyRepo } from '../energy-repo-factory';
import { UserRepo } from '../user-repo';
import { planImport, type PlannedWindow } from './import-planner';

/**
 * Audit stored coverage for [site midnight of `start`, `end`) and return the
 * day windows planImport says must be fetched. Needs no Tesla client, so a
 * caller can skip token and site loads when nothing is missing. Empty day
 * records (`getEmptyDays`) are looked up once something is planned: settled
 * ones are skipped unless forced, the rest carry their check time so a window
 * cap rotates through them (`selectWindows`).
 */
export async function planMissingWindows(
    site: { id: string; timezone: string; installed: Date | string; fresh_history_start?: Date | null; auth_restored_at?: Date | null },
    start: Date,
    end: Date,
    force = false,
    emptyDays: Pick<CompactHistoryStore, 'getEmptyDays'> = new CompactHistoryStore(pool),
    now = new Date()
): Promise<PlannedWindow[]> {
    const floor = site.fresh_history_start;
    if (floor && end <= floor) return [];
    const auditStartTime = getSiteMidnight(floor && floor > start ? floor : start, site.timezone);
    const existingCoverage = await createEnergyRepo(site.timezone).getDailyCoverage(
        site.id,
        auditStartTime,
        end,
        site.timezone
    );
    const options = {
        requestedRange: { start: auditStartTime, end },
        existingCoverage,
        timezone: site.timezone,
        installationDate: new Date(site.installed),
        freshHistoryStart: floor,
        forceRefetch: force,
        refetchOpenDays: true,
        reachableSince: await reachableSince(site, existingCoverage, auditStartTime, now),
        now,
    };
    const windows = planImport(options);
    // An empty record has no samples, so it plans like a missing day; only those need the lookup.
    if (force || !windows.some(w => w.fetchedAt === undefined && !w.openRetry)) return windows;
    const empty = await emptyDays.getEmptyDays(site.id, windows[0].start, windows[windows.length - 1].end, now);
    return empty.length === 0 ? windows : planImport({ ...options, emptyDays: empty });
}

/**
 * The site's last Tesla access restore, for aging open days. Only an open day that
 * ended over a gap-heal window ago can age, so other ranges skip the lookup.
 */
async function reachableSince(
    site: { id: string; auth_restored_at?: Date | null },
    coverage: DailyCoverageStat[],
    rangeStart: Date,
    now: Date
): Promise<Date | null> {
    if (site.auth_restored_at !== undefined) return site.auth_restored_at;
    const ageable = coverage.some(c => c.open) && now.getTime() - rangeStart.getTime() > (DAY_GAP_HEAL_DAYS + 1) * 24 * 3600000;
    return ageable ? new UserRepo().getAuthRestoredAtForSite(site.id) : null;
}
