import { Temporal } from '@js-temporal/polyfill';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthorizedSiteIds, getCurrentUser } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { EvCalendarRepo } from '@/features/ev-calendar/server/ev-calendar-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/trips', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        const user = await getCurrentUser();
        if (!user?.id || !(await getAuthorizedSiteIds()).includes(siteId)) return json({ error: 'Unauthorized' }, 401);

        const repo = new EvCalendarRepo(undefined, undefined, user.id);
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
