import { json, calendarMemberId, rejectCalendarWrite } from '../calendar-http';
import { after, NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/sync', async () => {
        const rejected = rejectCalendarWrite(req, 'optional');
        if (rejected) return rejected;

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => ({}))) as { force?: unknown } | null;
        const force = Boolean(body && typeof body === 'object' && body.force === true);

        const forecast = await getEvCalendarForecastForSite(siteId, {
            syncIfStale: true,
            forceSync: force,
            memberId,
            scheduleBackground: fn => {
                try { after(fn); } catch { /* Outside request lifecycle */ }
            },
        });
        if (!forecast) return json({ error: 'Site not found' }, 404);
        return json({ forecast }, 200);
    })(req);
}
