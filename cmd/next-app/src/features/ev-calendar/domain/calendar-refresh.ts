import { Temporal } from '@js-temporal/polyfill';
import type { CalendarSubscription } from '../contracts/calendar';

const SYNC_COOLDOWN_MS = 5 * 60 * 1000;
type Feed = Pick<CalendarSubscription, 'lastParsedAt' | 'lastFetchedAt'>;

export function parsedOnSiteDay(now: Temporal.Instant, timeZone: string) {
    const today = now.toZonedDateTimeISO(timeZone).toPlainDate();
    return ({ lastParsedAt }: Pick<Feed, 'lastParsedAt'>) => Boolean(lastParsedAt
        && Temporal.Instant.from(lastParsedAt).toZonedDateTimeISO(timeZone).toPlainDate().equals(today));
}

interface RefreshOptions {
    forceSync?: boolean;
    syncIfStale?: boolean;
    allowBlockingSync?: boolean;
    scheduleBackground?: (task: () => Promise<void>) => void;
}

export function calendarRefresh(
    visible: readonly Feed[], now: Date, timeZone: string, options: RefreshOptions,
): 'cached' | 'blocking' | 'background' {
    if (!visible.length) return 'cached';
    if (options.forceSync) return 'blocking';
    if (options.syncIfStale === false) return 'cached';
    const parsedToday = parsedOnSiteDay(Temporal.Instant.fromEpochMilliseconds(now.getTime()), timeZone);
    const stale = visible.some(feed => {
        if (!feed.lastFetchedAt || !parsedToday(feed)) return true;
        const fetched = Date.parse(feed.lastFetchedAt);
        return !Number.isFinite(fetched) || now.getTime() - fetched >= SYNC_COOLDOWN_MS;
    });
    if (!stale) return 'cached';
    return options.allowBlockingSync === false && options.scheduleBackground ? 'background' : 'blocking';
}
