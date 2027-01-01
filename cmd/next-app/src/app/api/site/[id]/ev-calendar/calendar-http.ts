import { after, NextResponse, type NextRequest } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { isCrossOriginRequest } from '@/lib/request-security';

export function json(body: unknown, status = 200) {
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
}

export async function calendarMemberId(siteId: string) {
    const user = await getCurrentUser();
    if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return null;
    return user.id;
}

export function isJsonContentType(req: NextRequest): boolean {
    return req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

// DELETE and manual sync accept an empty request without a JSON content type.
export function rejectCalendarWrite(req: NextRequest, body: 'json' | 'optional') {
    if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
    if (body === 'json' && !isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);
    return null;
}

export function scheduleBackground(task: () => Promise<void>) {
    try { after(task); } catch { /* Outside request lifecycle */ }
}
