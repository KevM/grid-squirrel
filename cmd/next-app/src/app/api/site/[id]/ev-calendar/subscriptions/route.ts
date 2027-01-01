import { sharedHome } from '@/lib/shared-home';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { defaultCalendarSyncDeps, clearTransientMapStops, syncSiteCalendars } from '@/features/ev-calendar/server/calendar-sync-service';
import { EvCalendarRepo, EvCalendarValidationError } from '@/features/ev-calendar/server/ev-calendar-repo';
import { CalendarUrlError } from '@/features/ev-calendar/server/ics-fetch';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo(undefined, undefined, user.id);
        const [subscriptions, ignoredLocations, shared] = await Promise.all([
            repo.listSubscriptions(siteId),
            repo.listIgnoredLocations(siteId),
            sharedHome(siteId, user.id),
        ]);
        return json({ subscriptions, ignoredLocations, shared }, 200);
    })(req);
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
        if (!isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => null)) as {
            url?: unknown;
            label?: unknown;
            taggedOnly?: unknown;
            maxRoundTripMiles?: unknown;
        } | null;
        if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, 400);
        if (typeof body.url !== 'string') return json({ error: 'Enter a calendar URL.' }, 400);
        if (body.taggedOnly !== undefined && typeof body.taggedOnly !== 'boolean') {
            return json({ error: 'taggedOnly must be true or false.' }, 400);
        }

        const repo = new EvCalendarRepo(undefined, undefined, user.id);
        try {
            const subscription = await repo.createSubscription(siteId, {
                url: body.url,
                label: typeof body.label === 'string' ? body.label : '',
                taggedOnly: body.taggedOnly,
                maxRoundTripMiles: typeof body.maxRoundTripMiles === 'number' ? body.maxRoundTripMiles : undefined,
                createdByUserId: user.id,
            });
            clearTransientMapStops(siteId);
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(user.id), { force: true }).catch(() => null);
            const subscriptions = await repo.listSubscriptions(siteId);
            const updated = subscriptions.find(s => s.id === subscription.id) ?? subscription;
            return json({ subscription: updated, subscriptions }, 201);
        } catch (error) {
            if (error instanceof EvCalendarValidationError || error instanceof CalendarUrlError) {
                return json({ error: error.message }, 400);
            }
            throw error;
        }
    })(req);
}
