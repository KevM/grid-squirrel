import { getTransientMapStops } from '@/features/ev-calendar/server/transient-map-stops';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { defaultCalendarSyncDeps } from '@/features/ev-calendar/server/calendar-sync-service';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/map-stops', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

        const rawDate = req.nextUrl.searchParams.get('date');
        const date = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
        const result = await getTransientMapStops(siteId, date, defaultCalendarSyncDeps(user.id));
        return json(result, 200);
    })(req);
}
