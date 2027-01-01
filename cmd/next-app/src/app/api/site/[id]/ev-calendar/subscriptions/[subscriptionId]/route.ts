import { json, calendarMemberId, rejectCalendarWrite } from '../../calendar-http';
import { calendarCars } from '@/features/ev-calendar/domain/calendar-cars';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { defaultCalendarSyncDeps, syncSiteCalendars } from '@/features/ev-calendar/server/calendar-sync-service';
import { EvCalendarRepo, EvCalendarValidationError } from '@/features/ev-calendar/server/ev-calendar-repo';
import { isCalendarColor } from '@/features/ev-calendar/contracts/calendar';
import { SmartShiftJobsRepo } from '@/features/smart-shift/server/jobs-repo';

export const dynamic = 'force-dynamic';

export function PATCH(
    req: NextRequest,
    context: { params: Promise<{ id: string; subscriptionId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions/[subscriptionId]', async () => {
        const rejected = rejectCalendarWrite(req, 'json');
        if (rejected) return rejected;

        const { id: siteId, subscriptionId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => null)) as {
            color?: unknown;
            label?: unknown;
            taggedOnly?: unknown;
            maxRoundTripMiles?: unknown;
        } | null;
        if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, 400);
        if (body.color !== undefined && !isCalendarColor(body.color)) {
            return json({ error: 'Choose a calendar color from the palette.' }, 400);
        }
        if (body.taggedOnly !== undefined && typeof body.taggedOnly !== 'boolean') {
            return json({ error: 'taggedOnly must be true or false.' }, 400);
        }

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        try {
            const updated = await repo.updateSubscription(siteId, subscriptionId, {
                label: body.label !== undefined ? (typeof body.label === 'string' ? body.label : '') : undefined,
                color: body.color,
                taggedOnly: body.taggedOnly,
                maxRoundTripMiles: body.maxRoundTripMiles !== undefined
                    ? (typeof body.maxRoundTripMiles === 'number' ? body.maxRoundTripMiles : Number.NaN)
                    : undefined,
            });
            if (!updated) return json({ error: 'Calendar subscription not found.' }, 404);
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(memberId), { force: true }).catch(() => null);
            const subscriptions = await repo.listSubscriptions(siteId);
            return json({
                subscription: subscriptions.find(s => s.id === subscriptionId) ?? updated,
                subscriptions,
            }, 200);
        } catch (error) {
            if (error instanceof EvCalendarValidationError) {
                return json({ error: error.message }, 400);
            }
            throw error;
        }
    })(req);
}

export function DELETE(
    req: NextRequest,
    context: { params: Promise<{ id: string; subscriptionId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions/[subscriptionId]', async () => {
        const rejected = rejectCalendarWrite(req, 'optional');
        if (rejected) return rejected;

        const { id: siteId, subscriptionId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        const jobsRepo = new SmartShiftJobsRepo();
        const jobs = await jobsRepo.listOrSeed(siteId);
        const pruneCars = calendarCars(jobs, 'subscription');
        const deleted = await repo.deleteSubscription(siteId, subscriptionId, { now: new Date(), cars: pruneCars });
        if (!deleted) return json({ error: 'Calendar subscription not found.' }, 404);

        if (await repo.hasSubscriptions(siteId)) {
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(memberId), { force: true }).catch(() => null);
        }
        const subscriptions = await repo.listSubscriptions(siteId);
        return json({ subscriptions }, 200);
    })(req);
}
