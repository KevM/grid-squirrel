import { getCurrentUser, isUserAdmin } from '@/lib/auth-checks';
import { readHistoryStatus } from '@/lib/support-access/grants';

export async function GET(_request: Request, { params }: { params: Promise<{ grantId: string }> }) {
    const user = await getCurrentUser();
    if (!user || !await isUserAdmin()) return new Response(null, { status: 403 });
    const { grantId } = await params;
    if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(grantId)) return new Response(null, { status: 404 });
    try {
        const status = await readHistoryStatus(grantId, user.id);
        return status ? Response.json(status, { headers: { 'Cache-Control': 'private, no-store' } })
            : new Response(null, { status: 404 });
    } catch {
        return new Response(null, { status: 503 });
    }
}
