import { Temporal } from '@js-temporal/polyfill';
import { defaultCalendarSyncDeps, syncSiteCalendars } from './calendar-sync-service';
import type { EvCalendarRepo } from './ev-calendar-repo';
import { getEvCalendarForecastForSite } from './ev-calendar-forecast-service';

// The edit is already committed. Wait for routing when possible, otherwise
// serve the cached plan and leave the feed invalidated for a later retry.
export async function syncAfterCalendarEdit(siteId: string, memberId: string) {
    await syncSiteCalendars(siteId, defaultCalendarSyncDeps(memberId), { force: true }).catch(() => null);
}

export async function readTripEditResult(
    repo: Pick<EvCalendarRepo, 'getSiteContext' | 'listTripForecasts'>,
    siteId: string,
    memberId: string,
    scheduleBackground: (task: () => Promise<void>) => void,
) {
    const context = await repo.getSiteContext(siteId, { includeMemberEmails: false });
    const today = context
        ? Temporal.Now.instant().toZonedDateTimeISO(context.timeZone).toPlainDate().toString()
        : undefined;
    const [trips, forecast] = await Promise.all([
        repo.listTripForecasts(siteId, today),
        getEvCalendarForecastForSite(siteId, { memberId, syncIfStale: false, scheduleBackground }),
    ]);
    return { trips, forecast };
}
