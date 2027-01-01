import { scheduleBackground, json, calendarMemberId, rejectCalendarWrite } from '../../calendar-http';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { readTripEditResult, syncAfterCalendarEdit } from '@/features/ev-calendar/server/calendar-edit-refresh';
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
        if (!body || (body.excluded === undefined && body.chainOverride === undefined)) {
            return json({ error: 'Provide excluded or chainOverride.' }, 400);
        }
        const { excluded, chainOverride } = body;
        if (excluded !== undefined && typeof excluded !== 'boolean') {
            return json({ error: 'excluded must be true or false.' }, 400);
        }
        if (chainOverride !== undefined && chainOverride !== null && typeof chainOverride !== 'boolean') {
            return json({ error: 'chainOverride must be true, false, or null.' }, 400);
        }

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        // Only a standalone exclusion can skip routing. Restores and chain edits always replan.
        const beforeTrips = excluded && chainOverride === undefined ? await repo.listTripForecasts(siteId) : [];
        const targetTrip = beforeTrips.find(t => t.id === tripId);
        const updated = await repo.updateTrip(siteId, tripId, { excluded, chainOverride });
        if (!updated) return json({ error: 'Trip not found.' }, 404);

        const needsFullResync = !targetTrip
            || targetTrip.chainedFromPrevious || beforeTrips.some(t =>
                t.id !== targetTrip.id && t.vehicleJobId === targetTrip.vehicleJobId
                && t.date === targetTrip.date && !t.excluded && t.skipReason === null && t.chainedFromPrevious);

        if (needsFullResync) {
            await syncAfterCalendarEdit(siteId, memberId);
        }

        return json(await readTripEditResult(repo, siteId, memberId, scheduleBackground));
    })(req);
}
