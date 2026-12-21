import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { isCrossOriginRequest } from '@/lib/request-security';
import { listGrants, revokeGrant, startGrant } from '@/lib/support-access/grants';

type Context = { params: Promise<{ id: string }> };

async function handle(request: Request, { params }: Context) {
    const { id } = await params;
    const user = await getCurrentUser();
    if (isCrossOriginRequest(request) || !user || !await verifySiteAccess(id)) {
        return new Response(null, { status: 403 });
    }
    const headers = { 'Cache-Control': 'private, no-store' };
    try {
        if (request.method === 'GET' || request.method === 'HEAD') return Response.json(await listGrants(id, user.id), { headers });
        if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
            return new Response(null, { status: 415 });
        }
        const body = await request.json().catch(() => null);
        if (request.method === 'DELETE') {
            if (typeof body?.grantId !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.grantId)) {
                return new Response(null, { status: 400 });
            }
            return new Response(null, { status: await revokeGrant(id, body.grantId, user.id) ? 204 : 404 });
        }
        if (body?.category !== 'history_status' || typeof body.adminId !== 'string' ||
            !body.adminId.trim() || body.adminId === user.id || typeof body.reason !== 'string' ||
            !body.reason.trim() || body.reason.length > 300) return new Response(null, { status: 400 });
        const grant = await startGrant(id, user.id, body.adminId, body.reason.trim());
        return grant ? Response.json(grant, { status: 201, headers }) : new Response(null, { status: 403 });
    } catch {
        return new Response(null, { status: 503 });
    }
}

export { handle as GET, handle as POST, handle as DELETE };
