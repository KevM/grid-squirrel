import { NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { Conflict, parseRequest } from '@/features/ev-calendar/planning/timeline-alternatives';
import { getTimeline } from '@/features/ev-calendar/planning/timeline-service';
import { logEvent, observeRoute } from '@/lib/observability';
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
        function reject(status: number, reason: string, sessionKey?: string) {
            const outcome = status === 500 ? 'failed' : status === 503 || reason === 'disabled' ? 'unavailable' : 'rejected';
            logEvent(status === 500 ? 'error' : 'info', 'ev.timeline.' + outcome, { ...fields(), reason });
            return NextResponse.json({ error: reason, sessionKey }, { status, headers });
        }
        try {
            if (process.env.EV_TIMELINE_ENABLED !== '1') return reject(404, 'disabled');
            if (isCrossOriginRequest(req)) return reject(403, 'cross_origin');
            if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
                return reject(415, 'content_type');
            }
            const { id: siteId } = await context.params;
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
                if (!('timeline' in result)) return reject(500, 'projection_failed');
                const response = NextResponse.json(result, { headers });
                logEvent('info', 'ev.timeline.completed', {
                    ...fields(), pointCount: result.timeline.points.length, optionCount: result.options.length,
                });
                return response;
            }
            if (!validBaseline(body)) return reject(400, 'invalid_request');
            const result = await getTimeline(siteId, user.id, body.vehicleJobId);
            if (result === 'missing') return reject(404, 'not_found');
            if (result === 'unavailable') return reject(503, 'inputs_unavailable');
            if (!('points' in result)) return reject(500, 'projection_failed');
            const response = NextResponse.json(result, { headers });
            logEvent('info', 'ev.timeline.completed', { ...fields(), pointCount: result.points.length });
            return response;
        } catch (error) {
            if (error instanceof Conflict) {
                const key = /^charge-\d{1,2}$/.test(error.message) ? error.message : undefined;
                return reject(409, 'stale', key);
            }
            return reject(500, 'projection_failed');
        }
    })(req);
}
