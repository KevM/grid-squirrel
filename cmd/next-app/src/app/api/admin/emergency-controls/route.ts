import { NextRequest, NextResponse } from 'next/server';
import { getCurrentSession, isUserAdmin } from '@/lib/auth-checks';
import { changeControl, readControls } from '@/lib/emergency-controls';
import { isControl } from '@/lib/emergency-control-types';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { readBoundedRequestText } from '@/lib/oauth/bounded-body';
import { isCrossOriginRequest } from '@/lib/request-security';

const path = '/api/admin/emergency-controls';
const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export const GET = observeRoute(path, async () => {
    if (!await isUserAdmin()) return json({ error: 'Forbidden' }, 403);
    return json(await readControls());
});

export const POST = observeRoute(path, async (request: NextRequest) => {
    if (!request.headers.get('origin') || isCrossOriginRequest(request)) return json({ error: 'Forbidden' }, 403);
    const session = await getCurrentSession();
    if (!session || !await isUserAdmin()) return json({ error: 'Forbidden' }, 403);
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
        return json({ error: 'Expected JSON' }, 415);
    }
    const raw = await readBoundedRequestText(request, 1024);
    if (raw === null) return json({ error: 'Request too large' }, 413);
    let input: unknown;
    try { input = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400); }
    const { control, paused, revision } = (input ?? {}) as Record<string, unknown>;
    if (!isControl(control) || typeof paused !== 'boolean' || typeof revision !== 'number'
        || !Number.isSafeInteger(revision) || revision < 0 || revision > 2147483647) {
        return json({ error: 'Invalid change' }, 400);
    }
    const actor = accountFingerprint(session.id);
    if (!await changeControl(control, paused, revision, actor)) return json({ error: 'Refresh controls' }, 409);
    logEvent('warn', 'emergency.changed', { actor, control, paused });
    return json({ ok: true });
});
