import { json, calendarMemberId, rejectCalendarWrite } from '../../calendar-http';
import { Temporal } from '@js-temporal/polyfill';
import { after, NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { defaultCalendarSyncDeps, syncSiteCalendars } from '@/features/ev-calendar/server/calendar-sync-service';
import { getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';
import { EvCalendarRepo } from '@/features/ev-calendar/server/ev-calendar-repo';

export const dynamic = 'force-dynamic';

export function DELETE(
    req: NextRequest,
    context: { params: Promise<{ id: string; ignoredId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/ignored-locations/[ignoredId]', async () => {
        const rejected = rejectCalendarWrite(req, 'optional');
        if (rejected) return rejected;

        const { id: siteId, ignoredId: rawId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const ignoredId = Number(rawId);
        if (!Number.isInteger(ignoredId) || ignoredId <= 0) return json({ error: 'Invalid ignored location id.' }, 400);

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        const removed = await repo.removeIgnoredLocation(siteId, ignoredId);
        if (!removed) return json({ error: 'Ignored location not found.' }, 404);

        if (await repo.hasSubscriptions(siteId)) {
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(memberId), { force: true }).catch(() => null);
        }

        const siteContext = await repo.getSiteContext(siteId);
        const today = siteContext
            ? Temporal.Now.instant().toZonedDateTimeISO(siteContext.timeZone).toPlainDate().toString()
            : undefined;
        const [ignoredLocations, trips, forecast] = await Promise.all([
            repo.listIgnoredLocations(siteId),
            repo.listTripForecasts(siteId, today),
            getEvCalendarForecastForSite(siteId, {
                memberId,
                syncIfStale: false,
                scheduleBackground: fn => {
                    try { after(fn); } catch { /* Outside request lifecycle */ }
                },
            }),
        ]);
        return json({ ignoredLocations, trips, forecast }, 200);
    })(req);
}
