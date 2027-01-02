import type { SiteWithTariffs } from '../db';
import type { SiteRepo } from '../site-repo';
import type { SiteRefreshRepo } from '../site-refresh-repo';
import { withImportLock } from '../import-lock';
import { TeslaRateLimitError } from '../tesla-fleet-errors';
import type { DateWindow } from './import-planner';
import type { EnergyDataRow } from './energy-transformer';

export function logSync(msg: string) {
    const ts = new Date().toISOString();
    console.log(`[${ts}] [Importer] ${msg}`);
}

export interface EnsureDataResult {
    complete: boolean;
    rows: EnergyDataRow[];
    processedWindows: number;
    totalWindows: number;
    /**
     * Site-local day starts whose stored record this run rewrote (`writeDay`
     * status `written`). Empty when every fetched day was unchanged or nothing
     * was planned, so callers can skip re-reading history.
     */
    changedDays: Date[];
    /**
     * Windows Tesla answered in this run (imported without error), in order. A failed
     * window is absent even when later ones succeed, so callers must not infer answered
     * days from `processedWindows`. Set by `importWindows`.
     */
    answeredWindows?: DateWindow[];
    /** True when `maxTimeMs` ran out before every window was tried. Set by `importWindows`. */
    timeBudgetExceeded?: boolean;
}

// Prevent multiple simultaneous syncs (persist across HMR in dev)
function pendingSyncs(): Set<string> {
    return (global as unknown as { importerPendingSyncs?: Set<string> }).importerPendingSyncs ??= new Set<string>();
}

function skippedImport(): EnsureDataResult {
    return { complete: false, rows: [], processedWindows: 0, totalWindows: 0, changedDays: [] };
}

/**
 * Run `work` holding the per-process and DB import locks for the site.
 * A busy lock returns an empty 0/0 result instead of running.
 */
export async function withSiteSync(
    siteRepo: SiteRepo,
    refreshRepo: SiteRefreshRepo,
    siteId: string,
    force: boolean,
    work: (site: SiteWithTariffs) => Promise<EnsureDataResult>
): Promise<EnsureDataResult> {
    if (pendingSyncs().has(siteId) && !force) {
        logSync(`Skip: Data for range already being synced for site ${siteId}`);
        return skippedImport();
    }

    if (!force) pendingSyncs().add(siteId);

    try {
        const site = await siteRepo.getSite(siteId);
        if (!site) throw new Error(`Site ${siteId} not found in database`);

        const lockResult = await withImportLock(
            refreshRepo,
            {
                siteId,
                lockDurationMs: 90000, // 90 seconds (resumable chunked requests)
                force,
                logLabel: 'Importer',
            },
            () => work(site)
        );

        if (lockResult.status === 'not-acquired') {
            logSync(`Skip: DB lock busy for site ${siteId}`);
            return skippedImport();
        }

        return lockResult.value;
    } finally {
        if (!force) {
            pendingSyncs().delete(siteId);
        }
    }
}

/** Import `toImport` one day window at a time within an optional time budget. */
export async function importWindows(
    writeWindow: (window: DateWindow, changed: (start: Date) => void) => Promise<EnergyDataRow[]>,
    toImport: DateWindow[],
    totalWindows: number,
    maxTimeMs?: number,
    onProgress?: (msg: string) => void,
    onDayChanged?: (dayStart: Date) => void
): Promise<EnsureDataResult> {
    const allRows: EnergyDataRow[] = [];
    const changedDays: Date[] = [];
    const answeredWindows: DateWindow[] = [];
    const dayChanged = (dayStart: Date) => {
        changedDays.push(dayStart);
        onDayChanged?.(dayStart);
    };
    let lastError: Error | null = null;
    let timeBudgetExceeded = false;
    const startTime = Date.now();

    for (const window of toImport) {
        if (maxTimeMs !== undefined && Date.now() - startTime >= maxTimeMs) {
            logSync(`Time budget reached (${maxTimeMs}ms) after processing ${answeredWindows.length}/${totalWindows} windows`);
            timeBudgetExceeded = true;
            break;
        }

        const dateStr = window.start.toISOString().split('T')[0];
        if (onProgress) onProgress(`Importing ${dateStr}...`);
        logSync(`Importing window: ${window.start.toISOString()} - ${window.end.toISOString()}`);
        try {
            const rows = await writeWindow(window, dayChanged);
            allRows.push(...rows);
            answeredWindows.push(window);
        } catch (error) {
            // A throttle stops the run: further requests would be refused too,
            // and the caller needs Tesla's deadline, not a partial result.
            if (error instanceof TeslaRateLimitError) throw error;
            console.error(`[Importer] Failed to import window ${window.start.toISOString()} - ${window.end.toISOString()}:`, error);
            if (onProgress) onProgress(`Error importing ${dateStr}: ${error instanceof Error ? error.message : String(error)}`);
            lastError = error instanceof Error ? error : new Error(String(error));
        }
    }

    if (toImport.length > 0 && answeredWindows.length === 0 && !timeBudgetExceeded) {
        throw lastError || new Error(`All ${toImport.length} import windows failed`);
    }

    // Complete only when every planned window imported. Failed
    // windows stay missing in the DB, so the next audit re-plans
    // them; reporting complete on partial success made the sync
    // client stop early and silently leave gaps. (totalWindows
    // === 0 is complete: 0 === 0 with no time budget spent.)
    const isComplete = !timeBudgetExceeded && answeredWindows.length === totalWindows;

    return {
        complete: isComplete,
        rows: allRows,
        processedWindows: answeredWindows.length,
        totalWindows,
        changedDays,
        answeredWindows,
        timeBudgetExceeded
    };
}
