import { json, calendarMemberId, rejectCalendarWrite } from '../../calendar-http';
import { Temporal } from '@js-temporal/polyfill';
import { after, NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { defaultCalendarSyncDeps, syncSiteCalendars } from '@/features/ev-calendar/server/calendar-sync-service';
import { getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';
import { EvCalendarRepo } from '@/features/ev-calendar/server/ev-calendar-repo';

export const dynamic = 'force-dynamic';

export function PATCH(
    req: NextRequest,
    context: { params: Promise<{ id: string; tripId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/trips/[tripId]', async () => {
        const rejected = rejectCalendarWrite(req, 'json');
        if (rejected) return rejected;

        const { id: siteId, tripId: rawTripId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const tripId = Number(rawTripId);
        if (!Number.isInteger(tripId) || tripId <= 0) return json({ error: 'Invalid trip id.' }, 400);

        const body = (await req.json().catch(() => null)) as {
            excluded?: unknown;
            chainOverride?: unknown;
        } | null;
        const hasExcluded = body !== null && typeof body === 'object' && body.excluded !== undefined;
        const hasChainOverride = body !== null && typeof body === 'object' && body.chainOverride !== undefined;
        if (!hasExcluded && !hasChainOverride) {
            return json({ error: 'Provide excluded or chainOverride.' }, 400);
        }
        if (hasExcluded && typeof body.excluded !== 'boolean') {
            return json({ error: 'excluded must be true or false.' }, 400);
        }
        if (hasChainOverride && body.chainOverride !== null && typeof body.chainOverride !== 'boolean') {
            return json({ error: 'chainOverride must be true, false, or null.' }, 400);
        }

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        const beforeTrips = typeof repo.listTripForecasts === 'function'
            ? await repo.listTripForecasts(siteId)
            : [];
        const targetTrip = beforeTrips.find(t => t.id === tripId) ?? null;

        let updated = true;
        if (hasExcluded) {
            updated = await repo.setTripExcluded(siteId, tripId, body.excluded as boolean);
        }
        if (updated && hasChainOverride) {
            updated = await repo.setTripChainOverride(siteId, tripId, body.chainOverride as boolean | null);
        }
        if (!updated) return json({ error: 'Trip not found.' }, 404);

        // A restored trip always needs a fresh route, even if an older client retained estimates.
        const needsFullResync = hasChainOverride || body.excluded === false || !targetTrip
            || targetTrip.chainedFromPrevious || beforeTrips.some(t =>
                t.id !== targetTrip.id && t.vehicleJobId === targetTrip.vehicleJobId
                && t.date === targetTrip.date && !t.excluded && t.skipReason === null && t.chainedFromPrevious);

        if (needsFullResync) {
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(memberId), { force: true }).catch(() => null);
        }

        const siteContext = await repo.getSiteContext(siteId);
        const today = siteContext
            ? Temporal.Now.instant().toZonedDateTimeISO(siteContext.timeZone).toPlainDate().toString()
            : undefined;
        const [trips, forecast] = await Promise.all([
            repo.listTripForecasts(siteId, today),
            getEvCalendarForecastForSite(siteId, {
                memberId,
                syncIfStale: false,
                scheduleBackground: fn => {
                    try { after(fn); } catch { /* Outside request lifecycle */ }
                },
            }),
        ]);
        return json({ trips, forecast }, 200);
    })(req);
}
