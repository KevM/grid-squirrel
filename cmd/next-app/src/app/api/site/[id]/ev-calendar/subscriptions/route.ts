import { json, calendarMemberId, rejectCalendarWrite } from '../calendar-http';
import { sharedHome } from '@/lib/shared-home';
import { NextRequest } from 'next/server';
import { observeRoute, setLogContext } from '@/lib/observability';
import { defaultCalendarSyncDeps, syncSiteCalendars } from '@/features/ev-calendar/server/calendar-sync-service';
import { EvCalendarRepo, EvCalendarValidationError } from '@/features/ev-calendar/server/ev-calendar-repo';
import { CalendarUrlError } from '@/features/ev-calendar/server/ics-fetch';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        const [subscriptions, ignoredLocations, shared] = await Promise.all([
            repo.listSubscriptions(siteId),
            repo.listIgnoredLocations(siteId),
            sharedHome(siteId, memberId),
        ]);
        return json({ subscriptions, ignoredLocations, shared }, 200);
    })(req);
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/subscriptions', async () => {
        const rejected = rejectCalendarWrite(req, 'json');
        if (rejected) return rejected;

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const memberId = await calendarMemberId(siteId);
        if (!memberId) return json({ error: 'Unauthorized' }, 401);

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

        const repo = new EvCalendarRepo(undefined, undefined, memberId);
        try {
            const subscription = await repo.createSubscription(siteId, {
                url: body.url,
                label: typeof body.label === 'string' ? body.label : '',
                taggedOnly: body.taggedOnly,
                maxRoundTripMiles: typeof body.maxRoundTripMiles === 'number' ? body.maxRoundTripMiles : undefined,
                createdByUserId: memberId,
            });
            await syncSiteCalendars(siteId, defaultCalendarSyncDeps(memberId), { force: true }).catch(() => null);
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
