import type { DayRecordJson } from '@/lib/day-records';
import type { MobileHistoryRefreshStatus } from '@/lib/mobile-dashboard-contract';

/** `200` body of `POST /api/site/[id]/days/today/refresh`. */
export interface TodayRefreshResponse {
    version: number;
    timeZone: string;
    status: MobileHistoryRefreshStatus;
    /** True when `knownEtag` still matched: `day` is null and the caller keeps its copy. */
    unchanged: boolean;
    day: DayRecordJson | null;
    /** Revision of today's stored record; null when it could not be read consistently. */
    etag: string | null;
}

export type TodayRefreshOutcome =
    | { kind: 'ok'; response: TodayRefreshResponse }
    | { kind: 'connection-required' }
    | { kind: 'error'; status?: number };

export interface TodayRefreshRequest {
    force?: boolean;
    checkOnly?: boolean;
    knownEtag?: string | null;
}

/**
 * One `POST /api/site/[id]/days/today/refresh`. The server resolves today in
 * the site's time zone and takes the import lease; passing `knownEtag` lets an
 * unchanged poll skip reading and returning the day payload.
 */
export async function requestTodayRefresh(
    fetchFn: typeof fetch,
    siteId: string,
    request: TodayRefreshRequest,
    signal?: AbortSignal,
): Promise<TodayRefreshOutcome> {
    const body: Record<string, unknown> = {};
    if (request.force) body.force = true;
    if (request.checkOnly) body.checkOnly = true;
    if (request.knownEtag) body.knownEtag = request.knownEtag;
    try {
        const res = await fetchFn(`/api/site/${encodeURIComponent(siteId)}/days/today/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
        });
        let payload: unknown = null;
        try {
            payload = await res.json();
        } catch {
            payload = null;
        }
        if (res.status === 409 && (payload as { code?: unknown } | null)?.code === 'TESLA_CONNECTION_REQUIRED') {
            return { kind: 'connection-required' };
        }
        if (!res.ok || !payload || typeof payload !== 'object') return { kind: 'error', status: res.status };
        const data = payload as Partial<TodayRefreshResponse>;
        if (typeof data.unchanged !== 'boolean') return { kind: 'error', status: res.status };
        return {
            kind: 'ok',
            response: {
                version: typeof data.version === 'number' ? data.version : 1,
                timeZone: typeof data.timeZone === 'string' ? data.timeZone : 'UTC',
                status: (typeof data.status === 'string' ? data.status : 'current') as MobileHistoryRefreshStatus,
                unchanged: data.unchanged,
                day: data.day && typeof data.day === 'object' ? data.day : null,
                etag: typeof data.etag === 'string' ? data.etag : null,
            },
        };
    } catch (err) {
        if ((err as Error).name !== 'AbortError') console.error('Today refresh error:', err);
        return { kind: 'error' };
    }
}
