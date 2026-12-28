import { NextRequest, NextResponse } from 'next/server';
import { getCurrentSession, verifySiteAccess } from '@/lib/auth-checks';
import { changeHomeAdminRequest, homeAdminRequestsEnabled } from '@/lib/home-admin-request';
import { isTrustedAdminWrite } from '@/lib/request-security';
import { logEvent, observeRoute } from '@/lib/observability';

const reply = (status: number) => new NextResponse(null, { status, headers: { 'Cache-Control': 'private, no-store' } });

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/home-admin-request', async () => {
        if (!homeAdminRequestsEnabled()) return reply(404);
        if (!isTrustedAdminWrite(req)) return reply(403);
        const session = await getCurrentSession();
        if (!session) return reply(401);
        const { id } = await context.params;
        if (!await verifySiteAccess(id, 'read')) return reply(403);
        const body: unknown = await req.json().catch(() => null);
        if (!body || typeof body !== 'object' || !('action' in body) || !('key' in body)
            || typeof body.key !== 'string' || !/^[a-f0-9]{64}$/.test(body.key)
            || (body.action !== 'withdraw' && ((body.action !== 'accept' && body.action !== 'claim')
                || !('authorized' in body) || body.authorized !== true
                || !('accepted' in body) || body.accepted !== true))) return reply(400);
        if (body.action === 'claim' && process.env.HOME_ADMIN_CLAIMS !== 'on') return reply(404);
        try {
            const changed = await changeHomeAdminRequest(id, session, body.key, body.action);
            logEvent('info', 'home.admin.request', { action: body.action, outcome: changed ? 'saved' : 'conflict' });
            return reply(changed ? 204 : 409);
        } catch {
            logEvent('error', 'home.admin.request.failed', { action: body.action });
            return reply(503);
        }
    })(req);
}
