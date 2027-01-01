import { json, calendarMemberId } from '../calendar-http';
import { getTransientMapStops } from '@/features/ev-calendar/server/transient-map-stops';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { defaultCalendarSyncDeps } from '@/features/ev-calendar/server/calendar-sync-service';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/map-stops', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const rawDate = req.nextUrl.searchParams.get('date');
        const date = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
        const result = await getTransientMapStops(siteId, date, defaultCalendarSyncDeps(memberId));
        return json(result, 200);
    })(req);
}
