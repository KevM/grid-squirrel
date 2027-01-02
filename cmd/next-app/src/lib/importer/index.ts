import { ensureSite } from './ensure-site';
import { planMissingWindows } from './missing-windows';
import { SiteRefreshRepo } from '@/lib/site-refresh-repo';
import { SiteWithTariffs } from '../db';
import { fetchHistoryRange } from './history-range';
import { TeslaClient } from '../tesla-client';
import { isTeslaAuthError } from '../tesla-fleet-errors';
import { EnergyRepo } from '../energy-repo';
import { createEnergyRepo } from '../energy-repo-factory';
import { SiteRepo } from '../site-repo';
import { UserRepo } from '../user-repo';
import type { EnergyDataRow } from './energy-transformer';
import { selectWindows, splitAtSiteMidnight, auditDays, type DateWindow } from './import-planner';
import { addDaysInSiteTimezone, getSiteMidnight } from '../date-utils';
import { importWindows, logSync, withSiteSync, type EnsureDataResult } from './import-run';
export type { EnsureDataResult } from './import-run';
import { pool } from '../db';
import { CompactHistoryStore } from '../energy-history/compact-history-store';
import { fetchDayForWrite } from '../energy-history/compact-day-fetch';
import { SAMPLE_INTERVAL_MS, isDayFetchFinal } from '../tesla-sample-timing';

export type { EnergyDataRow } from './energy-transformer';
export { planMissingWindows } from './missing-windows';

/** Where the importer writes v2 day records and finds days Tesla settled as empty. */
export type DayRecordStore = Pick<CompactHistoryStore, 'writeDay' | 'getDayRecordState' | 'getEmptyDays'>;

export class Importer {
    private client: TeslaClient;
    private readonly refreshRepo = new SiteRefreshRepo();
    private siteRepo: SiteRepo;
    private userRepo: UserRepo;
    private dayStore?: DayRecordStore;

    constructor(client: TeslaClient, dayStore?: DayRecordStore) {
        this.client = client;
        this.dayStore = dayStore;
        this.siteRepo = new SiteRepo();
        this.userRepo = new UserRepo();
    }

    /**
     * Write today's open record from Tesla's whole day so far, and yesterday's
     * until Tesla's answer for it is final (complete, or fetched after its last
     * sample was published; remaining gaps are gap-heal's). With no record for
     * yesterday, only a stored latest sample short of midnight fetches it (the
     * last refresh before midnight leaves yesterday's tail unfetched otherwise).
     * `rowsPersisted` counts the samples of days actually written.
     */
    async refreshTodayRecords(siteId: string, latestTimestamp: Date | null): Promise<{ rows: EnergyDataRow[]; rowsPersisted: number }> {
        const site = await this.siteRepo.getSite(siteId);
        if (!site) return { rows: [], rowsPersisted: 0 };
        const today = EnergyRepo.getSiteMidnight(new Date(), site.timezone);
        const yesterday = addDaysInSiteTimezone(today, -1, site.timezone);
        const state = await this.getDayStore().getDayRecordState(siteId, yesterday);
        const fetchYesterday = state
            ? state.status !== 'complete' && !isDayFetchFinal(state.fetchedAt, today)
            : latestTimestamp !== null && +latestTimestamp + SAMPLE_INTERVAL_MS < +today;
        const days = fetchYesterday && (!site.fresh_history_start || site.fresh_history_start < today) ? [yesterday, today] : [today];
        // Fetch together; a failed day (SOE included) writes nothing, so every stored day stays as it was.
        const fetched = await Promise.all(days.map(start => this.fetchDay(site, start)));
        const rows: EnergyDataRow[] = [];
        let rowsPersisted = 0;
        // One write at a time: concurrent writes for a site would contend for its day-record claim.
        for (const [i, day] of fetched.entries()) {
            rows.push(...day.rows);
            if (await this.writeFetchedDay(site, days[i], day) === 'written') rowsPersisted += day.rows.length;
        }
        return { rows, rowsPersisted };
    }

    async ensureDataForRange(
        siteId: string,
        start: Date,
        end: Date,
        onProgress?: (msg: string) => void,
        options?: {
            force?: boolean;
            maxTimeMs?: number;
            maxWindows?: number;
            /** Called as each day record is rewritten, including before a run that later throws. */
            onDayChanged?: (dayStart: Date) => void;
        }
    ): Promise<EnsureDataResult> {
        const force = options?.force ?? false;
        const maxWindows = options?.maxWindows;
        return withSiteSync(this.siteRepo, this.refreshRepo, siteId, force, async site => {
            logSync(`Audit Start: ${siteId}, Range: ${start.toISOString()} to ${end.toISOString()}, force=${force}`);
            if (onProgress) onProgress(`Checking data coverage...`);

            const windows = await planMissingWindows(site, start, end, force, this.getDayStore());

            const toImport = selectWindows(windows, maxWindows);
            return importWindows(this.windowWriter(siteId), toImport, windows.length, options?.maxTimeMs, onProgress, options?.onDayChanged);
        });
    }

    /**
     * Re-import exactly these site-local day windows, even when stored
     * coverage says they are complete (e.g. a few missing samples or rows
     * attributed before a tariff existed). Same lock as ensureDataForRange,
     * never forced, so the app's own imports are not interrupted; the upsert
     * fills missing rows and corrects existing ones.
     */
    async refetchDays(
        siteId: string,
        days: DateWindow[],
        options: { maxTimeMs?: number; maxWindows?: number }
    ): Promise<EnsureDataResult> {
        return withSiteSync(this.siteRepo, this.refreshRepo, siteId, false, async site => {
            const floor = site.fresh_history_start;
            const eligible = floor ? days.filter(day => day.end > floor) : days;
            const toImport = options.maxWindows === undefined ? eligible : eligible.slice(0, options.maxWindows);
            logSync(`Refetch Start: ${siteId}, ${toImport.length}/${days.length} days`);
            return importWindows(this.windowWriter(siteId), toImport, eligible.length, options.maxTimeMs);
        });
    }

    private windowWriter(siteId: string) {
        return (window: DateWindow, changed: (start: Date) => void) =>
            this.importDayRecords(siteId, window.start, window.end, changed);
    }

    /**
     * One `writeDay` per site-local day the window touches, from one Tesla fetch
     * of the whole day (SOE required). The record replaces the day, so a partial
     * window still writes its whole day.
     */
    private async importDayRecords(siteId: string, start: Date, end: Date, onDayChanged?: (dayStart: Date) => void): Promise<EnergyDataRow[]> {
        const site = await this.siteRepo.getSite(siteId);
        if (!site) throw new Error(`Site ${siteId} not found in database`);
        const rows: EnergyDataRow[] = [];
        for (const chunk of splitAtSiteMidnight({ start, end }, site.timezone)) {
            const dayStart = getSiteMidnight(chunk.start, site.timezone);
            const day = await this.fetchDay(site, dayStart);
            if (await this.writeFetchedDay(site, dayStart, day) === 'written') onDayChanged?.(dayStart);
            rows.push(...day.rows);
        }
        return rows;
    }

    private async fetchDay(site: SiteWithTariffs, start: Date) {
        try {
            const day = await fetchDayForWrite(this, site, start);
            if (day.rows.length > 0 && site.user_id) await this.userRepo.updateLastChecked(site.user_id);
            return day;
        } catch (err: unknown) {
            await this.revokeOnAuthError(site, err);
            throw err;
        }
    }

    private async writeFetchedDay(site: SiteWithTariffs, start: Date, day: { rows: EnergyDataRow[]; fetchedAt: Date }) {
        const result = await this.getDayStore().writeDay(site.id, start, day.rows, day.fetchedAt, new Date());
        if (result.status === 'busy') throw new Error(`Day record write busy for ${start.toISOString()}`);
        logSync(`Day record ${start.toISOString()}: ${result.status} (${day.rows.length} samples${result.dayStatus ? `, ${result.dayStatus}` : ''})`);
        return result.status;
    }

    private getDayStore(): DayRecordStore {
        return this.dayStore ??= new CompactHistoryStore(pool);
    }

    private async revokeOnAuthError(site: SiteWithTariffs, err: unknown): Promise<void> {
        if (!isTeslaAuthError(err)) return;
        // Only the generation-guarded refresh coordinator can retire a grant.
        // A Fleet rejection here may belong to a superseded login or missing scope.
        this.siteRepo.invalidateCache(site.id);
    }

    /**
     * `requireSoe`: fail instead of returning rows without SOC when the SOE request
     * fails. Set it when the rows will replace a stored day wholesale (compact
     * backfill), since nothing else would preserve the SOC already stored.
     */
    async fetchRange(site: SiteWithTariffs, start: Date, end: Date, period: string = "day", options: { requireSoe?: boolean } = {}): Promise<EnergyDataRow[]> {
        return fetchHistoryRange(this.client, site, start, end, period, options);
    }

    ensureSite(siteId: string, createdByUserId?: string, teslaId = siteId) {
        return ensureSite(this.client, this.siteRepo, this.userRepo, siteId, createdByUserId, teslaId);
    }

    async auditRange(siteId: string, start: Date, end: Date) {
        const site = await this.siteRepo.getSite(siteId);
        if (!site) return { error: 'Site not found' };

        const existingCoverage = await createEnergyRepo(site.timezone).getDailyCoverage(siteId, start, end, site.timezone);
        const now = new Date();

        const days = auditDays({
            requestedRange: { start, end },
            freshHistoryStart: site.fresh_history_start,
            existingCoverage,
            timezone: site.timezone,
            now,
        });

        const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: site.timezone });
        return days.map(d => ({
            date: formatter.format(d.windowStart),
            isToday: d.isToday,
            count: d.count,
            first: d.firstInWindow ? new Date(d.firstInWindow).toISOString() : null,
            last: d.lastInWindow ? new Date(d.lastInWindow).toISOString() : null,
            windowStart: d.windowStart.toISOString(),
            windowEnd: d.windowEnd.toISOString(),
            effectiveWindowEnd: d.effectiveWindowEnd.toISOString(),
            missingStart: d.missingStart,
            missingEnd: d.missingEnd,
            gapMs: d.lastInWindow ? d.effectiveWindowEnd.getTime() - d.lastInWindow : null,
        }));
    }
}
