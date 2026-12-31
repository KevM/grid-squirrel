import { NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { Conflict, parseRequest } from '@/lib/ev-calendar/timeline-alternatives';
import { getTimeline } from '@/lib/ev-calendar/timeline-service';
import { logEvent, observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store, max-age=0' };

function validBaseline(body: unknown): body is { vehicleJobId: string; edits: [] } {
    return !!body && typeof body === 'object' && Object.keys(body).length === 2
        && 'vehicleJobId' in body && typeof body.vehicleJobId === 'string'
        && !!body.vehicleJobId.trim() && body.vehicleJobId.length <= 128
        && 'edits' in body && Array.isArray(body.edits) && !body.edits.length;
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/timeline', async () => {
        const start = Date.now();
        let mode = 'baseline';
        const fields = () => ({ mode, version: 1, durationMs: Date.now() - start });
        function reject(status: number, reason: string) {
            const outcome = status === 500 ? 'failed' : status === 503 || reason === 'disabled' ? 'unavailable' : 'rejected';
            logEvent(status === 500 ? 'error' : 'info', 'ev.timeline.' + outcome, { ...fields(), reason });
            return NextResponse.json({ error: reason }, { status, headers });
        }
        try {
            if (process.env.EV_TIMELINE_ENABLED !== '1') return reject(404, 'disabled');
            if (isCrossOriginRequest(req)) return reject(403, 'cross_origin');
            if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
                return reject(415, 'content_type');
            }
            const { id: siteId } = await context.params;
            setLogContext({ siteId });
            const user = await getCurrentUser();
            if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return reject(401, 'unauthorized');
            const reader = req.body?.getReader();
            if (!reader) return reject(400, 'invalid_request');
            let text = '';
            const decoder = new TextDecoder();
            while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                text += decoder.decode(chunk.value, { stream: true });
                if (text.length > 4096) {
                    await reader.cancel();
                    return reject(413, 'too_large');
                }
            }
            let body: unknown;
            try { body = JSON.parse(text + decoder.decode()); } catch { return reject(400, 'invalid_request'); }
            const preview = parseRequest(body);
            if (preview) {
                mode = 'preview';
                const result = await getTimeline(siteId, user.id, preview.vehicleJobId, preview);
                if (typeof result === 'string') return reject(409, 'stale');
                logEvent('info', 'ev.timeline.completed', fields());
                return NextResponse.json(result, { headers });
            }
            if (!validBaseline(body)) return reject(400, 'invalid_request');
            const result = await getTimeline(siteId, user.id, body.vehicleJobId);
            if (result === 'missing') return reject(404, 'not_found');
            if (result === 'unavailable') return reject(503, 'inputs_unavailable');
            logEvent('info', 'ev.timeline.completed', { ...fields(), pointCount: 'points' in result ? result.points.length : 0 });
            return NextResponse.json(result, { headers });
        } catch (error) {
            if (error instanceof Conflict) return NextResponse.json({error:'stale',sessionKey:error.message}, {status:409,headers});
            return reject(500, 'projection_failed');
        }
    })(req);
}
