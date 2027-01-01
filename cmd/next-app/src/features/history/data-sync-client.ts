/**
 * Client side of `POST /api/site/[id]/days`: fills past complete days around
 * the viewed date first, then the rest of the billing period (chunked to <= 92
 * days), and reports stored-history changes.
 *
 * The page is refreshed only from `onHistoryChanged`, which fires at most once
 * per request and only when stored history actually changed (newly filled days
 * or a day whose `fetchedAt`/status moved). An already-covered period or a
 * failed request with nothing written causes no refresh.
 */

import { runSyncStep, type DataSyncDeps, type SyncStepResult } from './day-fill-client';
import { planSyncSlices, freePartOf, type DaySlice } from './domain/day-ranges';
import { addCalendarDays, siteLocalDateString } from '@/lib/calendar-day';
import type { TodayRefreshOutcome } from '@/features/site-state/today-refresh-client';
import { FULL_HISTORY_FREE_FILL_DAYS } from '@/features/full-history/contracts/history-access-contract';

/** Retry limits shared by chunks: 92 days / 3 windows per fill = 31 requests, plus retry headroom. */
export const MAX_SYNC_ATTEMPTS = 40;
const MAX_CONSECUTIVE_IDLE = 2;
const MAX_CONSECUTIVE_BUSY = 3;
/** Maximum `Retry-After` wait we'll sleep through in a background tab. */
const MAX_RETRY_AFTER_MS = 60_000;

/** Run one fill request, hide the indicator, and notify if stored history changed. */
async function syncAndNotify(deps: DataSyncDeps, slice: DaySlice): Promise<SyncStepResult> {
    const result = await runSyncStep(deps, slice);
    if (!deps.signal.aborted) {
        deps.onIdle();
        let revisionMoved = false;
        if (result.historyRevision && deps.knownRevision) {
            if (deps.knownRevision.current !== null && result.historyRevision !== deps.knownRevision.current) {
                revisionMoved = true;
            }
            deps.knownRevision.current = result.historyRevision;
        }
        if (result.changedDays.length > 0 || revisionMoved) {
            deps.onHistoryChanged(result.changedDays);
        }
    }
    return result;
}

/**
 * Repeat a single `<= 92`-day slice until `complete`, respecting retry/backoff
 * limits, `529 Retry-After`, and `409 TESLA_CONNECTION_REQUIRED`.
 */
async function syncSliceUntilDone(
    deps: DataSyncDeps,
    slice: DaySlice,
): Promise<{ complete: boolean; stopAll: boolean; notEnabled?: boolean; historyStart?: string }> {
    const sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    let attempts = 0;
    let consecutiveIdle = 0;
    let consecutiveBusy = 0;
    let historyStart: string | undefined;

    while (attempts < MAX_SYNC_ATTEMPTS && !deps.signal.aborted) {
        const res = await syncAndNotify(deps, slice);
        if (res.historyStart) historyStart = res.historyStart;
        if (res.complete) return { complete: true, stopAll: false, historyStart };
        if (res.stopAll) return { complete: false, stopAll: true, historyStart };
        if (res.notEnabled) return { complete: false, stopAll: false, notEnabled: true, historyStart };

        if (res.rateLimited) {
            const waitMs = res.retryAfterMs ?? 5_000;
            if (waitMs > MAX_RETRY_AFTER_MS) {
                return { complete: false, stopAll: true, historyStart };
            }
            deps.onStatus('active', 'Rate limited by Tesla, retrying shortly...');
            await sleep(waitMs);
            attempts++;
            continue;
        }

        if (res.busy) {
            consecutiveBusy++;
            if (consecutiveBusy >= MAX_CONSECUTIVE_BUSY) {
                return { complete: false, stopAll: false, historyStart };
            }
            await sleep(1000 * consecutiveBusy);
            attempts++;
            continue;
        }
        consecutiveBusy = 0;

        if (!res.partial) {
            return { complete: false, stopAll: false, historyStart };
        }

        if (res.changedDays.length === 0) {
            consecutiveIdle++;
            if (consecutiveIdle >= MAX_CONSECUTIVE_IDLE) {
                return { complete: false, stopAll: false, historyStart };
            }
            await sleep(1000);
        } else {
            consecutiveIdle = 0;
            await sleep(500);
        }
        attempts++;
    }

    return { complete: false, stopAll: false, historyStart };
}

/**
 * Sync past complete days in `[start, min(end, yesterday)]` in `<= 92`-day
 * chunks, prioritizing the hot zone around `viewDate` first.
 * Returns whether all slices completed (or there were no past days to sync). A slice refused as
 * not enabled (reaching before the free year) is skipped quietly and counts as done, so the page
 * does not retry it until the site opts in; its days inside the free year are still filled, and once
 * the gate is known, slices wholly before the free year are not sent.
 */
export async function runDataSync(
    deps: DataSyncDeps,
    range: { start: Date; end: Date; viewDate?: Date },
): Promise<boolean> {
    const now = deps.now?.() ?? new Date();
    const slices = planSyncSlices(range, now, deps.siteTimezone);
    if (slices.length === 0) return true;

    const sessionDeps: DataSyncDeps = {
        ...deps,
        knownDays: deps.knownDays ?? new Map<string, string>(),
    };

    let allComplete = true;
    let knownHistoryStart: string | undefined;
    // The first day the server fills without the opt-in; the server checks the same rule.
    const freeFrom = addCalendarDays(siteLocalDateString(now, deps.siteTimezone), -FULL_HISTORY_FREE_FILL_DAYS);
    let gated = false;

    for (const slice of slices) {
        if (sessionDeps.signal.aborted) return false;
        if (knownHistoryStart && addCalendarDays(slice.from, slice.days) <= knownHistoryStart) {
            continue;
        }
        if (gated && addCalendarDays(slice.from, slice.days) <= freeFrom) continue;
        let outcome = await syncSliceUntilDone(sessionDeps, slice);
        if (outcome.notEnabled) {
            // Quiet skip, without a retry or an error: the slice reaches before the free year. Its
            // free part, if any, is filled on its own; the slices around it go on.
            gated = true;
            const freePart = freePartOf(slice, freeFrom);
            if (!freePart) continue;
            outcome = await syncSliceUntilDone(sessionDeps, freePart);
            if (outcome.notEnabled) continue;
        }
        if (outcome.historyStart) knownHistoryStart = outcome.historyStart;
        if (outcome.stopAll) return false;
        if (!outcome.complete) allComplete = false;
    }

    return allComplete && !sessionDeps.signal.aborted;
}

/**
 * Today's refresh for DataSyncer: runs `refreshToday` (normally the shared
 * SiteStore's `POST /days/today/refresh`) and emits `onHistoryChanged` when
 * today's stored record changed since this caller last looked: the server
 * imported new samples (`changed`), or the record's etag moved (another tab,
 * the header poll or a phone imported meanwhile). `409` changes nothing.
 */
export async function refreshTodayViaDayRefresh(
    deps: Pick<DataSyncDeps, 'siteTimezone' | 'signal' | 'onHistoryChanged' | 'now'>,
    refreshToday: () => Promise<TodayRefreshOutcome>,
    /** `missedLook`: an earlier look failed before any baseline was known. */
    lastSeenEtag: { current: string | null; missedLook?: boolean },
    /** The etag the page rendered with: the first look's baseline, so a change another caller fetched first still counts. */
    renderedEtag: () => string | null = () => null,
): Promise<boolean> {
    const outcome = await refreshToday();
    if (deps.signal.aborted) return false;
    if (outcome.kind !== 'ok') {
        if (lastSeenEtag.current === null) lastSeenEtag.missedLook = true;
        return false;
    }
    lastSeenEtag.current ??= renderedEtag();
    const { status, etag } = outcome.response;
    // With no baseline at all after a failed look, another caller may have
    // imported in between: refresh rather than assume the page is current.
    const unknownSinceMiss = lastSeenEtag.current === null && lastSeenEtag.missedLook === true;
    lastSeenEtag.missedLook = false;
    const etagMoved = unknownSinceMiss
        || (etag !== null && lastSeenEtag.current !== null && etag !== lastSeenEtag.current);
    if (etag !== null) lastSeenEtag.current = etag;
    if (status === 'changed' || etagMoved) {
        const today = siteLocalDateString(deps.now?.() ?? new Date(), deps.siteTimezone);
        deps.onHistoryChanged([today]);
        return true;
    }
    return false;
}
