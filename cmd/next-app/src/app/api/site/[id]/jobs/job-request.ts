import { NextResponse, type NextRequest } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SmartShiftJobsNotFoundError, SmartShiftJobsValidationError } from '@/features/load-planning/server/jobs-repo';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function jobRequest<P extends { id: string }>(
    req: NextRequest,
    params: Promise<P>,
    route: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    run: (params: P, body: Record<string, unknown>) => Promise<unknown>,
) {
    return observeRoute(route, async () => {
        const expectsBody = method === 'POST' || method === 'PATCH';
        if (method !== 'GET' && isCrossOriginRequest(req)) {
            return json({ error: 'Cross-origin requests are not allowed' }, 403);
        }
        if (expectsBody && req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
            return json({ error: 'Content-Type must be application/json' }, 415);
        }
        const path = await params;
        setLogContext({ siteId: path.id });
        const allowed = method === 'GET' ? await verifySiteAccess(path.id, 'read') : await verifySiteAccess(path.id);
        if (!allowed) return json({ error: 'Unauthorized' }, 401);

        const body = expectsBody ? await req.json().catch(() => null) : {};
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return json({ error: 'Invalid request body' }, 400);
        }
        try {
            return json(await run(path, body), method === 'POST' ? 201 : 200);
        } catch (error) {
            if (error instanceof SmartShiftJobsValidationError) return json({ error: error.message }, 400);
            if (error instanceof SmartShiftJobsNotFoundError) return json({ error: error.message }, 404);
            throw error;
        }
    })(req);
}
