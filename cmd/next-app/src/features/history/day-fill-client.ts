import { addCalendarDays } from '@/lib/calendar-day';
import type { DaySlice } from './domain/day-ranges';

export type SyncStatus = 'checking' | 'active';

export interface DayFillRecord {
    day: string;
    dayStart: string;
    status: string;
    final: boolean;
    fetchedAt: string | null;
}

export interface DayFillResponse {
    version: number;
    timeZone: string;
    status: 'complete' | 'partial' | 'busy';
    historyStart?: string;
    /** Site-local `YYYY-MM-DD` days rewritten by this request. */
    changedDays?: string[];
    /** Current stored-history revision for the requested billing period, when supplied. */
    historyRevision?: string;
    days: DayFillRecord[];
}

export interface SyncStepResult {
    complete: boolean;
    partial: boolean;
    busy: boolean;
    rateLimited: boolean;
    retryAfterMs?: number;
    stopAll: boolean;
    error: boolean;
    /** The slice reaches before the free year and the site has not opted in to its full history. */
    notEnabled: boolean;
    historyStart?: string;
    historyRevision?: string;
    /** Site-local `YYYY-MM-DD` days whose stored record changed during this request. */
    changedDays: string[];
}

export interface DataSyncDeps {
    siteId: string;
    /** Site IANA timezone used to compute site-local `YYYY-MM-DD` dates. */
    siteTimezone?: string;
    fetch: typeof fetch;
    signal: AbortSignal;
    onStatus: (status: SyncStatus, message?: string) => void;
    /** A request finished (or failed); the indicator can hide. */
    onIdle: () => void;
    /** Stored history changed: refresh what shows it. Called once per request that changed something. */
    onHistoryChanged: (changedDays: string[]) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => Date;
    /** Billing period rendered by the page, for detecting concurrent imports from other tabs/clients. */
    period?: { start: Date; end: Date };
    /** Mutable ref holding the rendered period's stored-history revision. */
    knownRevision?: { current: string | null };
    /** Per-day signature map (`YYYY-MM-DD` -> `status:fetchedAt` or `'missing'`) carried across steps. */
    knownDays?: Map<string, string>;
}

function parseRetryAfterMs(res: Response, body: { retryAt?: unknown } | null, nowMs: number): number | undefined {
    const header = res.headers.get('retry-after');
    if (header !== null) {
        const seconds = Number(header);
        if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
        const asDate = Date.parse(header);
        if (Number.isFinite(asDate)) return Math.max(0, asDate - nowMs);
    }
    if (typeof body?.retryAt === 'string') {
        const asDate = Date.parse(body.retryAt);
        if (Number.isFinite(asDate)) return Math.max(0, asDate - nowMs);
    }
    return undefined;
}

function detectChangedDays(
    slice: DaySlice,
    days: DayFillRecord[],
    knownDays: Map<string, string>,
    serverChangedDays?: string[],
): string[] {
    const byDay = new Map(days.map(d => [d.day, d]));
    const changed = new Set<string>(
        Array.isArray(serverChangedDays)
            ? serverChangedDays.filter((d): d is string => typeof d === 'string' && d.length > 0)
            : [],
    );

    for (let i = 0; i < slice.days; i++) {
        const ymd = addCalendarDays(slice.from, i);
        const rec = byDay.get(ymd);
        const nextSig = rec ? `${rec.status}:${rec.fetchedAt ?? ''}` : 'missing';
        const prevSig = knownDays.get(ymd);

        if (prevSig !== undefined && prevSig !== nextSig) {
            changed.add(rec?.day ?? ymd);
        }
        knownDays.set(ymd, nextSig);
    }

    return Array.from(changed);
}

/** One `POST /api/site/[id]/days` request for a single `<= 92`-day slice. */
export async function runSyncStep(deps: DataSyncDeps, slice: DaySlice): Promise<SyncStepResult> {
    const { siteId, signal, onStatus } = deps;
    const knownDays = deps.knownDays ?? new Map<string, string>();
    const result: SyncStepResult = {
        complete: false,
        partial: false,
        busy: false,
        rateLimited: false,
        stopAll: false,
        error: false,
        notEnabled: false,
        changedDays: [],
    };
    const nowFn = deps.now ?? (() => new Date());
    onStatus('checking');

    try {
        const requestBody: Record<string, unknown> = { from: slice.from, days: slice.days };
        if (deps.period) {
            requestBody.periodStart = deps.period.start.toISOString();
            requestBody.periodEnd = deps.period.end.toISOString();
        }
        const res = await deps.fetch(`/api/site/${encodeURIComponent(siteId)}/days`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
            signal,
        });

        let payload: unknown = null;
        try {
            payload = await res.json();
        } catch {
            payload = null;
        }

        if (res.status === 409) {
            const code = (payload as { code?: unknown } | null)?.code;
            if (code === 'TESLA_CONNECTION_REQUIRED') {
                return { ...result, stopAll: true };
            }
            return { ...result, error: true };
        }

        if (res.status === 403 && (payload as { code?: unknown } | null)?.code === 'FULL_HISTORY_NOT_ENABLED') {
            return { ...result, notEnabled: true };
        }

        if (res.status === 529) {
            const throttlePayload = payload as { retryAt?: unknown; changedDays?: unknown; historyRevision?: unknown } | null;
            const retryAfterMs = parseRetryAfterMs(res, throttlePayload, nowFn().getTime());
            const changedDays = Array.isArray(throttlePayload?.changedDays)
                ? throttlePayload.changedDays.filter((d): d is string => typeof d === 'string' && d.length > 0)
                : [];
            const historyRevision = typeof throttlePayload?.historyRevision === 'string'
                ? throttlePayload.historyRevision
                : undefined;
            return { ...result, rateLimited: true, retryAfterMs, changedDays, historyRevision };
        }

        if (!res.ok || !payload || typeof payload !== 'object') {
            return { ...result, error: true };
        }

        const data = payload as Partial<DayFillResponse>;
        const days = Array.isArray(data.days) ? data.days : [];
        result.changedDays = detectChangedDays(slice, days, knownDays, data.changedDays);
        if (typeof data.historyStart === 'string') result.historyStart = data.historyStart;
        if (typeof data.historyRevision === 'string') result.historyRevision = data.historyRevision;

        if (data.status === 'complete') {
            result.complete = true;
        } else if (data.status === 'partial') {
            result.partial = true;
            onStatus('active', 'Importing historical data...');
        } else if (data.status === 'busy') {
            result.busy = true;
            onStatus('active', 'Waiting for another sync...');
        } else {
            result.error = true;
        }
    } catch (err) {
        if ((err as Error).name !== 'AbortError') console.error('Data sync error:', err);
        result.error = true;
    }

    return result;
}
