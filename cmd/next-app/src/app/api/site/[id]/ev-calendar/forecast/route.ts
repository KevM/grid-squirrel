import { json, calendarMemberId } from '../calendar-http';
import { after, NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/forecast', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const syncIfStale = req.nextUrl.searchParams.get('sync') !== '0';
        const forecast = await getEvCalendarForecastForSite(siteId, {
            memberId,
            syncIfStale,
            scheduleBackground: fn => {
                try { after(fn); } catch { /* Outside request lifecycle */ }
            },
        });
        if (!forecast) return json({ error: 'Site not found' }, 404);
        return json({ forecast }, 200);
    })(req);
}
