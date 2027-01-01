import { json, calendarMemberId } from '../calendar-http';
import { Temporal } from '@js-temporal/polyfill';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { EvCalendarRepo } from '@/features/ev-calendar/server/ev-calendar-repo';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/trips', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        const [siteContext, ignoredLocations] = await Promise.all([
            repo.getSiteContext(siteId, { includeMemberEmails: false }),
            repo.listIgnoredLocations(siteId),
        ]);
        if (!siteContext) return json({ error: 'Site not found' }, 404);

        const today = Temporal.Now.instant().toZonedDateTimeISO(siteContext.timeZone).toPlainDate().toString();
        const trips = await repo.listTripForecasts(siteId, today);
        return json({ trips, ignoredLocations, home: siteContext.home }, 200);
    })(req);
}
