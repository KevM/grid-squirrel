import { scheduleBackground, json, calendarMemberId, rejectCalendarWrite } from '../../calendar-http';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { readTripEditResult, syncAfterCalendarEdit } from '@/features/ev-calendar/server/calendar-edit-refresh';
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
            await syncAfterCalendarEdit(siteId, memberId);
        }

        const [ignoredLocations, result] = await Promise.all([
            repo.listIgnoredLocations(siteId),
            readTripEditResult(repo, siteId, memberId, scheduleBackground),
        ]);
        return json({ ignoredLocations, ...result }, 200);
    })(req);
}
