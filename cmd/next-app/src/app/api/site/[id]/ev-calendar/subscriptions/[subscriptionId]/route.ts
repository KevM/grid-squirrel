import { NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { defaultCalendarSyncDeps, clearTransientMapStops, syncSiteCalendars } from '@/features/ev-calendar/server/calendar-sync-service';
import { EvCalendarRepo, EvCalendarValidationError } from '@/features/ev-calendar/server/ev-calendar-repo';
import { isCalendarColor } from '@/features/ev-calendar/contracts/calendar';
import { resolveCarDrivingSettings } from '@/features/smart-shift/domain/jobs';
import { SmartShiftJobsRepo } from '@/features/smart-shift/server/jobs-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function PATCH(
    req: NextRequest,
    context: { params: Promise<{ id: string; subscriptionId: string }> },
) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions/[subscriptionId]', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
        if (!isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);

        const { id: siteId, subscriptionId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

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

        const repo = new EvCalendarRepo(undefined, undefined, user.id);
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
            clearTransientMapStops(siteId);
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(user.id), { force: true }).catch(() => null);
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
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);

        const { id: siteId, subscriptionId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo(undefined, undefined, user.id);
        const jobsRepo = new SmartShiftJobsRepo();
        const jobs = await jobsRepo.listOrSeed(siteId);
        const pruneCars = jobs
            .filter(j => j.kind === 'car' && j.carSettings)
            .map(j => ({
                jobId: j.id,
                capacityKwh: j.carSettings!.capacityKwh,
                initialStateOfCharge: j.carSettings!.initialStateOfCharge,
                driving: resolveCarDrivingSettings(j.carSettings!),
                createdAt: j.createdAt ?? null,
            }));
        const deleted = await repo.deleteSubscription(siteId, subscriptionId, { now: new Date(), cars: pruneCars });
        if (!deleted) return json({ error: 'Calendar subscription not found.' }, 404);

        clearTransientMapStops(siteId);
        if (await repo.hasSubscriptions(siteId)) {
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(user.id), { force: true }).catch(() => null);
        }
        const subscriptions = await repo.listSubscriptions(siteId);
        return json({ subscriptions }, 200);
    })(req);
}
