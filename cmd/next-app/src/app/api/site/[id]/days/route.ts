import { NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { withRequestContext } from '@/lib/request-context';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isTeslaConnectionRequired, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';
import { parseFill } from '@/features/history/domain/day-page';
import { readDayPage } from '@/features/history/server/read-day-page';
import { fillDayPage } from '@/features/history/server/fill-day-page';
import { dayResponse } from './day-response';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ROUTE = '/api/site/[id]/days';
const json = dayResponse('private, no-store, max-age=0');
const reconnect = () => json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }, 409);

/** Whole seconds until `at`, rounded up so a client never retries early. */
function retryAfterSeconds(at: number): string {
    return String(Math.max(Math.ceil((at - Date.now()) / 1000), 0));
}

/**
 * A site's day records for the phone: `from` (default today) through `to` (default today, clamped to today),
 * both inclusive site-local dates. Read-only: never calls Tesla. Each response covers at most 92 calendar
 * days from `from`; `nextFrom` continues the range while it runs past that window.
 * Without `changedSince`, dates with no stored day are returned as `missing` within the window.
 * `changedSince` keeps only days fetched strictly after it, so sync with an overlap: `fetchedAt` is when
 * the Tesla request started, not when the record committed.
 * A calendar read (no `changedSince`) carries an ETag from row metadata and answers a matching
 * `If-None-Match` with 304 before any payload is read; all-final past ranges are browser-cacheable
 * (`day-records-http-cache.ts`). A `changedSince` sync is never cached.
 */
export function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute(ROUTE, (req: Request) => readDays(req, params))(request);
}

async function readDays(request: Request, params: Promise<{ id: string }>): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await params;
            setLogContext({ siteId });
            if (!(await verifySiteAccess(siteId, 'read'))) return json({ error: 'Unauthorized' }, 401);
            const page = await readDayPage(siteId, new URL(request.url).searchParams, request.headers.get('If-None-Match'));
            switch (page.kind) {
                case 'missing': return json({ error: 'Site not found' }, 404);
                case 'invalid': return json({ error: page.error }, 400);
                case 'unchanged': return new NextResponse(null, { status: 304, headers: page.headers });
                case 'page': return json(page.body, 200, page.headers);
            }
        } catch (error) {
            console.error('[site-days] request failed:', error);
            return json({ error: 'Failed to fetch day records' }, 500);
        }
    });
}

/**
 * Fill complete site-local days `[from, from + days)` from Tesla, then return their day records.
 * Idempotent: stored and settled-empty days are skipped, so a client retries the same slice
 * until `status` is `complete` (`partial` ran out of budget, `busy` found another import running).
 * `historyStart` is the first day that can hold data (installation or the backfill boundary);
 * a slice wholly before it is complete without calling Tesla.
 * A Tesla throttle stops the fill and answers 529 with Tesla's `Retry-After`; days already
 * written stay written and are skipped on the retry.
 * A fill that would import from before the free year (`FULL_HISTORY_FREE_FILL_DAYS`) answers 403
 * `FULL_HISTORY_NOT_ENABLED` until the site opts in to its full history.
 */
export function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute(ROUTE, (req: Request) => fillDays(req, params))(request);
}

async function fillDays(request: Request, params: Promise<{ id: string }>): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await params;
            setLogContext({ siteId });
            if (!(await verifySiteAccess(siteId, 'read'))) return json({ error: 'Unauthorized' }, 401);
            let body: unknown;
            try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
            const fill = parseFill(body);
            if (!fill) return json({ error: 'Invalid request' }, 400);
            const result = await fillDayPage(siteId, fill);
            switch (result.kind) {
                case 'missing': return json({ error: 'Site not found' }, 404);
                case 'future': return json({ error: 'Range must end by today' }, 400);
                case 'locked': return json({ error: 'Your full history loads after you choose Load history.', code: 'FULL_HISTORY_NOT_ENABLED' }, 403);
                case 'reconnect': return reconnect();
                case 'filled': return json(result.body);
                case 'limited': {
                    const { retryAt, retryAfterSource, changedDays, historyRevision } = result;
                    return json({
                        error: 'Tesla is limiting requests', code: 'TESLA_RATE_LIMITED', retryAt: retryAt.toISOString(),
                        retryAfterSource, changedDays, historyRevision,
                    }, 529, { 'Retry-After': retryAfterSeconds(+retryAt) });
                }
            }
        } catch (error) {
            if (isTeslaConnectionRequired(error)) return reconnect();
            if (error instanceof TeslaRefreshBackoffError) {
                return json({ error: error.message, code: error.code }, 503, { 'Retry-After': retryAfterSeconds(error.retryAfter) });
            }
            console.error('[site-days] fill failed:', error);
            return json({ error: 'Failed to fill day records' }, 500);
        }
    });
}
