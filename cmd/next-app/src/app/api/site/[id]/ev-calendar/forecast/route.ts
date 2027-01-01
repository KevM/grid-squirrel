import { after, NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/forecast', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

        const syncIfStale = req.nextUrl.searchParams.get('sync') !== '0';
        const forecast = await getEvCalendarForecastForSite(siteId, {
            memberId: user.id,
            syncIfStale,
            scheduleBackground: fn => {
                try { after(fn); } catch { /* Outside request lifecycle */ }
            },
        });
        if (!forecast) return json({ error: 'Site not found' }, 404);
        return json({ forecast }, 200);
    })(req);
}
