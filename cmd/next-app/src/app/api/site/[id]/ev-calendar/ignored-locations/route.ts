import { scheduleBackground, json, calendarMemberId, rejectCalendarWrite } from '../calendar-http';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { readTripEditResult, syncAfterCalendarEdit } from '@/features/ev-calendar/server/calendar-edit-refresh';
import { EvCalendarRepo, EvCalendarValidationError } from '@/features/ev-calendar/server/ev-calendar-repo';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/ignored-locations', async () => {
        const rejected = rejectCalendarWrite(req, 'json');
        if (rejected) return rejected;

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => null)) as {
            tripId?: unknown;
            location?: unknown;
            label?: unknown;
        } | null;
        if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, 400);

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        const label = typeof body.label === 'string' ? body.label : '';
        try {
            let ignored;
            if (typeof body.tripId === 'number' && Number.isInteger(body.tripId) && body.tripId > 0) {
                ignored = await repo.ignoreTripLocation(siteId, body.tripId, label);
                if (!ignored) return json({ error: 'Trip not found.' }, 404);
            } else if (typeof body.location === 'string') {
                ignored = await repo.addIgnoredLocation(siteId, body.location, label);
            } else {
                return json({ error: 'Provide tripId or location.' }, 400);
            }

            await syncAfterCalendarEdit(siteId, memberId);

            const [ignoredLocations, result] = await Promise.all([
                repo.listIgnoredLocations(siteId),
                readTripEditResult(repo, siteId, memberId, scheduleBackground),
            ]);
            return json({ ignoredLocation: ignored, ignoredLocations, ...result }, 201);
        } catch (error) {
            if (error instanceof EvCalendarValidationError) return json({ error: error.message }, 400);
            throw error;
        }
    })(req);
}
